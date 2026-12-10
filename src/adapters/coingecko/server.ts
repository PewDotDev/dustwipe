/**
 * Coingecko Pro API (onchain / GeckoTerminal data for Solana, plus SOL→USD).
 * Server-only: the API key is read from COINGECKO_API_KEY here and never leaves the server.
 * The browser reaches these functions only through the /api/coingecko routes.
 *
 * Endpoints checked against docs.coingecko.com on 2026-12-10:
 *   GET /onchain/simple/networks/solana/token_price/{addresses}   up to 100 addresses (Analyst+)
 *   GET /onchain/networks/solana/tokens/multi/{addresses}          up to 50 addresses (Analyst+)
 *   GET /onchain/networks/solana/tokens/{address}/info             one token, no batch version
 *   GET /onchain/networks/solana/tokens/{address}/trades           Analyst+, trading_period up to 30d
 *   GET /onchain/networks/solana/tokens/{address}/top_holders      Analyst+, at most 40 on Solana
 *   GET /simple/price?ids=solana&vs_currencies=usd
 * Onchain numbers arrive as strings; `last_trade_timestamp` is unix seconds (string or number).
 */
import "server-only";
import { cacheLife } from "next/cache";
import type { Address, Holder, Pool, TokenInfo, TokenPrice, Trade } from "@/engine";

const BASE_URL = "https://pro-api.coingecko.com/api/v3";
const NETWORK = "solana";

/** Batch limits on the Analyst plan. */
export const PRICE_BATCH_LIMIT = 100;
export const MULTI_BATCH_LIMIT = 50;
/** Top holders asked for per token (Solana allows at most 40). */
const TOP_HOLDERS = 10;

/** Whether the server has a Coingecko key. */
export function hasApiKey(): boolean {
  return Boolean(process.env.COINGECKO_API_KEY);
}

/**
 * GET a Coingecko path, cached for 60 s. A 404 is a cacheable "no data" (null);
 * any other failure throws, so it is not cached.
 */
async function cachedGet(pathAndQuery: string): Promise<unknown> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 60, expire: 300 });

  const apiKey = process.env.COINGECKO_API_KEY;
  if (!apiKey) throw new Error("COINGECKO_API_KEY is not set on the server");
  const response = await fetch(`${BASE_URL}${pathAndQuery}`, {
    headers: { accept: "application/json", "x-cg-pro-api-key": apiKey },
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Coingecko responded ${response.status} for ${pathAndQuery.split("?")[0]}`);
  return response.json();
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

// ---------------------------------------------------------------------------

interface SimpleTokenPriceResponse {
  data?: {
    attributes?: {
      token_prices?: Record<string, string | null>;
      last_trade_timestamp?: Record<string, string | number | null>;
    };
  };
}

/** USD prices and last trade times, up to 100 mints per call. Includes tokens whose pools have gone idle. */
export async function getTokenPrices(mints: Address[]): Promise<Record<Address, TokenPrice | null>> {
  const result: Record<Address, TokenPrice | null> = {};
  for (const batch of chunks([...new Set(mints)], PRICE_BATCH_LIMIT)) {
    const body = (await cachedGet(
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
}

interface JsonApiResource {
  id: string;
  type: string;
  attributes?: Record<string, unknown>;
  relationships?: Record<string, { data?: { id: string; type: string }[] | { id: string; type: string } | null }>;
}

/** Each mint's most liquid pool, up to 50 mints per call. */
export async function getTopPools(mints: Address[]): Promise<Record<Address, Pool | null>> {
  const result: Record<Address, Pool | null> = Object.fromEntries(mints.map((mint) => [mint, null]));
  for (const batch of chunks([...new Set(mints)], MULTI_BATCH_LIMIT)) {
    const body = (await cachedGet(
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

/** Token info and security data (one call per token). */
export async function getTokenInfo(mint: Address): Promise<TokenInfo | null> {
  const body = (await cachedGet(`/onchain/networks/${NETWORK}/tokens/${mint}/info`)) as {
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
}

/** `"yes"` / `"no"` (or a boolean) → a boolean field; null or anything else leaves it unknown. */
function yesNo<K extends string>(key: K, value: unknown): Partial<Record<K, boolean>> {
  if (value === "yes" || value === true) return { [key]: true } as Record<K, boolean>;
  if (value === "no" || value === false) return { [key]: false } as Record<K, boolean>;
  return {};
}

/** The most recent trade in the last 30 days, if any (Analyst+). */
export async function getRecentTrades(mint: Address): Promise<Trade[]> {
  const body = (await cachedGet(
    `/onchain/networks/${NETWORK}/tokens/${mint}/trades?trading_period=30d&per_page=1`,
  )) as { data?: JsonApiResource[] } | null;
  return (body?.data ?? [])
    .map((trade) => ({
      at: String(trade.attributes?.block_timestamp ?? ""),
      volumeUsd: toNumber(trade.attributes?.volume_in_usd) ?? 0,
    }))
    .filter((trade) => trade.at !== "")
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/** The token's largest holders (Analyst+). */
export async function getTopHolders(mint: Address): Promise<Holder[]> {
  const body = (await cachedGet(
    `/onchain/networks/${NETWORK}/tokens/${mint}/top_holders?holders=${TOP_HOLDERS}`,
  )) as { data?: { attributes?: { holders?: { address?: string; percentage?: string }[] } } } | null;
  return (body?.data?.attributes?.holders ?? []).map((holder) => ({
    address: String(holder.address ?? ""),
    percentage: toNumber(holder.percentage) ?? 0,
  }));
}

/** SOL's price in USD. */
export async function getSolUsdPrice(): Promise<number> {
  const body = (await cachedGet(`/simple/price?ids=solana&vs_currencies=usd`)) as {
    solana?: { usd?: number };
  } | null;
  const usd = body?.solana?.usd;
  if (typeof usd !== "number") throw new Error("Coingecko returned no SOL price");
  return usd;
}
