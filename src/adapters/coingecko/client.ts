/**
 * Coingecko onchain (GeckoTerminal) data for Solana, plus SOL→USD: request paths and response
 * parsing, independent of where the requests go. The server sends them to the Pro API with the
 * key (./server). The demo recording script does the same when the key is set, and otherwise
 * sends them to the public keyless GeckoTerminal and Coingecko APIs, which serve the same shapes.
 *
 * Paths are relative to the Pro API root (`https://pro-api.coingecko.com/api/v3`). Endpoints
 * checked against docs.coingecko.com on 2026-12-10:
 *   GET /onchain/simple/networks/solana/token_price/{addresses}   up to 100 addresses (Analyst+)
 *   GET /onchain/networks/solana/tokens/multi/{addresses}          up to 50 addresses (Analyst+)
 *   GET /onchain/networks/solana/tokens/{address}/info             one token, no batch version
 *   GET /onchain/networks/solana/tokens/{address}/trades           Analyst+, trading_period up to 30d
 *   GET /onchain/networks/solana/tokens/{address}/top_holders      Analyst+, at most 40 on Solana
 *   GET /simple/price?ids=solana&vs_currencies=usd
 * Onchain numbers arrive as strings; `last_trade_timestamp` is unix seconds (string or number).
 */
import type { Address, Holder, Pool, TokenInfo, TokenPrice, Trade } from "@/engine";

/**
 * GETs a path relative to the Pro API root and returns the JSON body; null when the answer is a
 * 404 ("no data"). Any other failure throws.
 */
export type CoingeckoGet = (pathAndQuery: string) => Promise<unknown>;

export interface BatchLimits {
  /** Addresses per onchain token price call. */
  prices: number;
  /** Addresses per `tokens/multi` call. */
  multi: number;
}

/** Batch limits on the Analyst plan. */
export const PRO_BATCH_LIMITS: BatchLimits = { prices: 100, multi: 50 };
/** Batch limits of the public keyless GeckoTerminal API. */
export const PUBLIC_BATCH_LIMITS: BatchLimits = { prices: 30, multi: 30 };

const NETWORK = "solana";
/** Top holders asked for per token (Solana allows at most 40). */
const TOP_HOLDERS = 10;

export interface CoingeckoClient {
  /** USD prices and last trade times. Includes tokens whose pools have gone idle. */
  getTokenPrices(mints: Address[]): Promise<Record<Address, TokenPrice | null>>;
  /** Each mint's most liquid pool. */
  getTopPools(mints: Address[]): Promise<Record<Address, Pool | null>>;
  /** Token info and security data (one call per token). */
  getTokenInfo(mint: Address): Promise<TokenInfo | null>;
  /** The most recent trade in the last 30 days, if any (Analyst+). */
  getRecentTrades(mint: Address): Promise<Trade[]>;
  /** The token's largest holders (Analyst+). */
  getTopHolders(mint: Address): Promise<Holder[]>;
  /** SOL's price in USD. */
  getSolUsdPrice(): Promise<number>;
}

export function createCoingeckoClient(get: CoingeckoGet, limits: BatchLimits = PRO_BATCH_LIMITS): CoingeckoClient {
  return {
    async getTokenPrices(mints) {
      const result: Record<Address, TokenPrice | null> = {};
      for (const batch of chunks([...new Set(mints)], limits.prices)) {
        const body = (await get(
          `/onchain/simple/networks/${NETWORK}/token_price/${batch.join(",")}?include_inactive_source=true`,
        )) as SimpleTokenPriceResponse | null;
        const attributes = body?.data?.attributes;
        for (const mint of batch) {
          const priceUsd = toNumber(byAddress(attributes?.token_prices, mint));
          const lastTradeAt = unixToIso(byAddress(attributes?.last_trade_timestamp, mint));
          result[mint] = priceUsd === undefined ? null : { priceUsd, ...(lastTradeAt && { lastTradeAt }) };
        }
      }
      return result;
    },

    async getTopPools(mints) {
      const result: Record<Address, Pool | null> = Object.fromEntries(mints.map((mint) => [mint, null]));
      for (const batch of chunks([...new Set(mints)], limits.multi)) {
        const body = (await get(
          `/onchain/networks/${NETWORK}/tokens/multi/${batch.join(",")}?include=top_pools&include_inactive_source=true`,
        )) as { data?: JsonApiResource[]; included?: JsonApiResource[] } | null;
        const pools = new Map((body?.included ?? []).filter((item) => item.type === "pool").map((item) => [item.id, item]));
        for (const token of body?.data ?? []) {
          const address = String(token.attributes?.address ?? "");
          const mint = batch.find((candidate) => candidate.toLowerCase() === address.toLowerCase());
          if (!mint) continue;
          const refs = token.relationships?.top_pools?.data;
          const candidates = (Array.isArray(refs) ? refs : [])
            .map((ref) => pools.get(ref.id))
            .filter((pool): pool is JsonApiResource => pool !== undefined)
            .map(toPool);
          result[mint] = candidates.reduce<Pool | null>(
            (best, pool) => (!best || pool.liquidityUsd > best.liquidityUsd ? pool : best),
            null,
          );
        }
      }
      return result;
    },

    async getTokenInfo(mint) {
      const body = (await get(`/onchain/networks/${NETWORK}/tokens/${mint}/info`)) as {
        data?: { attributes?: Record<string, unknown> };
      } | null;
      const attributes = body?.data?.attributes;
      if (!attributes) return null;
      const gtScore = toNumber(attributes.gt_score);
      const isHoneypot = attributes.is_honeypot;
      const websites = Array.isArray(attributes.websites) ? attributes.websites.map(String) : undefined;
      const imageUrl = typeof attributes.image_url === "string" && attributes.image_url !== "missing.png"
        ? attributes.image_url
        : undefined;
      return {
        mint,
        name: String(attributes.name ?? ""),
        symbol: String(attributes.symbol ?? ""),
        ...(imageUrl && { imageUrl }),
        ...(gtScore !== undefined && { gtScore }),
        ...((typeof isHoneypot === "boolean" || ["yes", "no", "unknown"].includes(String(isHoneypot))) && {
          isHoneypot: isHoneypot as TokenInfo["isHoneypot"],
        }),
        ...yesNo("freezeAuthority", attributes.freeze_authority),
        ...yesNo("mintAuthority", attributes.mint_authority),
        ...(websites && { websites }),
      };
    },

    async getRecentTrades(mint) {
      // No `per_page`: for a quiet token, a page smaller than the trades in the window makes
      // Coingecko time out (408 after ~25 s, seen 2026-12-12). The full page answers fast.
      const body = (await get(`/onchain/networks/${NETWORK}/tokens/${mint}/trades?trading_period=30d`)) as {
        data?: JsonApiResource[];
      } | null;
      return (body?.data ?? [])
        .map((trade) => ({
          at: String(trade.attributes?.block_timestamp ?? ""),
          volumeUsd: toNumber(trade.attributes?.volume_in_usd) ?? 0,
        }))
        .filter((trade) => trade.at !== "")
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
        .slice(0, 1);
    },

    async getTopHolders(mint) {
      const body = (await get(
        `/onchain/networks/${NETWORK}/tokens/${mint}/top_holders?holders=${TOP_HOLDERS}`,
      )) as { data?: { attributes?: { holders?: { address?: string; percentage?: string }[] } } } | null;
      return (body?.data?.attributes?.holders ?? []).map((holder) => ({
        address: String(holder.address ?? ""),
        percentage: toNumber(holder.percentage) ?? 0,
      }));
    },

    async getSolUsdPrice() {
      const body = (await get(`/simple/price?ids=solana&vs_currencies=usd`)) as { solana?: { usd?: number } } | null;
      const usd = body?.solana?.usd;
      if (typeof usd !== "number") throw new Error("Coingecko returned no SOL price");
      return usd;
    },
  };
}

interface SimpleTokenPriceResponse {
  data?: {
    attributes?: {
      token_prices?: Record<string, string | null>;
      last_trade_timestamp?: Record<string, string | number | null>;
    };
  };
}

interface JsonApiResource {
  id: string;
  type: string;
  attributes?: Record<string, unknown>;
  relationships?: Record<string, { data?: { id: string; type: string }[] | { id: string; type: string } | null }>;
}

function toPool(resource: JsonApiResource): Pool {
  const attributes = resource.attributes ?? {};
  const volume = attributes.volume_usd as Record<string, unknown> | undefined;
  const volume24hUsd = toNumber(volume?.h24);
  const lastTradeAt = unixToIso(attributes.last_trade_timestamp);
  return {
    address: String(attributes.address ?? resource.id.replace(/^solana_/, "")),
    name: String(attributes.name ?? ""),
    liquidityUsd: toNumber(attributes.reserve_in_usd) ?? 0,
    ...(volume24hUsd !== undefined && { volume24hUsd }),
    ...(lastTradeAt && { lastTradeAt }),
  };
}

/** `"yes"` / `"no"` (or a boolean) → a boolean field; null or anything else leaves it unknown. */
function yesNo<K extends string>(key: K, value: unknown): Partial<Record<K, boolean>> {
  if (value === "yes" || value === true) return { [key]: true } as Record<K, boolean>;
  if (value === "no" || value === false) return { [key]: false } as Record<K, boolean>;
  return {};
}

function chunks<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += size) result.push(items.slice(i, i + size));
  return result;
}

/** Looks a mint up in a response map keyed by address, tolerating a different letter case. */
function byAddress<T>(map: Record<string, T> | undefined, mint: Address): T | undefined {
  if (!map) return undefined;
  if (mint in map) return map[mint];
  const lower = mint.toLowerCase();
  const key = Object.keys(map).find((candidate) => candidate.toLowerCase() === lower);
  return key === undefined ? undefined : map[key];
}

function toNumber(value: unknown): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : undefined;
}

/** Unix seconds (string or number) → ISO 8601. */
function unixToIso(value: unknown): string | undefined {
  const seconds = toNumber(value);
  return seconds === undefined || seconds <= 0 ? undefined : new Date(seconds * 1000).toISOString();
}
