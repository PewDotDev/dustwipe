/**
 * Fixture adapters: implement the engine's three ports from recorded fixture files.
 * They drive demo mode (`?demo=1`) and the engine tests. The demo wallet's fixtures are recorded
 * from the live APIs by `pnpm run record:demo` (scripts/record-demo.ts) and loaded lazily, so they
 * never weigh on pages that aren't in demo mode.
 */
import type {
  Address,
  MarketData,
  Pool,
  SwapQuoter,
  TokenAccount,
  TokenInfo,
  Trade,
  WalletReader,
} from "@/engine";
import { quoteFromJson, type SellQuoteJson } from "@/adapters/jupiter/wire";
import { RateLimitedError } from "@/engine/problems";

/** Fixture file shapes: bigints are stored as decimal strings. */
export interface WalletFixture {
  owner: Address;
  tokenAccounts: {
    address: Address;
    mint: Address;
    amount: string;
    decimals: number;
    program: string;
    rentLamports: string;
    frozen: boolean;
    extensions: {
      transferFee?: { withheldAmount: string };
      transferHook?: boolean;
      nonTransferable?: boolean;
      closeBlockers?: string[];
      burnBlockers?: string[];
    };
    nft: { supply?: string; hasCollectionOrEditionMetadata?: boolean };
  }[];
}

export interface MarketFixture {
  /** ISO 8601 time the data was recorded: "now" for judging how long ago a token last traded. */
  recordedAt?: string;
  solUsd: number;
  tokens: Record<
    Address,
    {
      info: TokenInfo | null;
      priceUsd: number | null;
      /** ISO 8601 time of the last trade, as the batched price call reports it. */
      lastTradeAt?: string;
      pools: Pool[];
      trades: Trade[];
      holders?: { address: Address; percentage: number }[];
    }
  >;
}

export interface QuotesFixture {
  /** Recorded `/build` responses keyed by input mint, bigints as strings. */
  quotes: Record<Address, SellQuoteJson>;
  /** Demo mode only: mints whose quote arrives late, failing twice before it comes through. */
  late?: Address[];
}

export interface Fixtures {
  wallet: WalletFixture;
  market: MarketFixture;
  quotes: QuotesFixture;
}

/** The synthetic demo wallet's owner: a made-up address nobody holds the keys to. */
export const DEMO_OWNER: Address = "DemoWa11et1111111111111111111111111111111111";

export function createFixtureAdapters(fixtures: Fixtures): { wallet: WalletReader; market: MarketData; quoter: SwapQuoter } {
  const wallet: WalletReader = {
    async getTokenAccounts(owner) {
      if (owner !== fixtures.wallet.owner) return [];
      return fixtures.wallet.tokenAccounts.map(toTokenAccount);
    },
  };

  const token = (mint: Address) => fixtures.market.tokens[mint];

  const market: MarketData = {
    async getTokenPrices(mints) {
      return Object.fromEntries(
        mints.map((mint) => {
          const data = token(mint);
          if (data?.priceUsd == null) return [mint, null];
          return [mint, { priceUsd: data.priceUsd, ...(data.lastTradeAt && { lastTradeAt: data.lastTradeAt }) }];
        }),
      );
    },
    async getTokenInfo(mint) {
      return token(mint)?.info ?? null;
    },
    async getTopPools(mints) {
      return Object.fromEntries(
        mints.map((mint) => {
          const pools = token(mint)?.pools ?? [];
          const top = pools.reduce<Pool | null>((best, pool) => (!best || pool.liquidityUsd > best.liquidityUsd ? pool : best), null);
          return [mint, top];
        }),
      );
    },
    async getRecentTrades(mint) {
      return token(mint)?.trades ?? [];
    },
    async getTopHolders(mint) {
      return token(mint)?.holders ?? [];
    },
    async getSolUsdPrice() {
      return fixtures.market.solUsd;
    },
  };

  const quoter: SwapQuoter = {
    async quoteSellAll({ mint }) {
      const quote = fixtures.quotes.quotes[mint];
      return quote ? quoteFromJson(quote) : null;
    },
  };

  return { wallet, market, quoter };
}

/** The demo wallet's recorded fixtures, loaded on demand. */
export async function loadDemoFixtures(): Promise<Fixtures> {
  const [wallet, market, quotes] = await Promise.all([
    import("@/fixtures/demo/wallet.json"),
    import("@/fixtures/demo/market.json"),
    import("@/fixtures/demo/quotes.json"),
  ]);
  return {
    wallet: wallet.default as WalletFixture,
    market: market.default as MarketFixture,
    quotes: quotes.default as QuotesFixture,
  };
}

/** When the demo's data was recorded: demo mode judges trade ages as of then, so it never goes stale. */
export function recordedAt(fixtures: Fixtures): Date | undefined {
  return fixtures.market.recordedAt ? new Date(fixtures.market.recordedAt) : undefined;
}

export interface DemoTiming {
  /** How long an ordinary quote takes. */
  quoteMs: number;
  /** How long a late quote takes, each time it is asked for. */
  lateQuoteMs: number;
  /** How many times a late quote fails before it comes through. */
  lateFailures: number;
}

export const DEMO_TIMING: DemoTiming = { quoteMs: 400, lateQuoteMs: 5000, lateFailures: 2 };

/**
 * Adapters for demo mode: the fixtures, with quotes that take a moment to arrive, as real ones
 * do. The mints marked late take longer and fail at first (as when Jupiter is busy), so a card
 * stays on "Checking sale price…" and the review screen's Try again can be seen.
 */
export function createDemoAdapters(fixtures: Fixtures, timing: DemoTiming = DEMO_TIMING) {
  const adapters = createFixtureAdapters(fixtures);
  const late = new Set(fixtures.quotes.late ?? []);
  const asked = new Map<Address, number>();
  const quoter: SwapQuoter = {
    async quoteSellAll(request) {
      const isLate = late.has(request.mint);
      await pause(isLate ? timing.lateQuoteMs : timing.quoteMs);
      const attempt = (asked.get(request.mint) ?? 0) + 1;
      asked.set(request.mint, attempt);
      if (isLate && attempt <= timing.lateFailures) throw new RateLimitedError("Sale prices are busy, retrying shortly");
      return adapters.quoter.quoteSellAll(request);
    },
  };
  return { ...adapters, quoter };
}

function pause(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

function toTokenAccount(raw: WalletFixture["tokenAccounts"][number]): TokenAccount {
  const { transferFee, ...flags } = raw.extensions;
  return {
    address: raw.address,
    mint: raw.mint,
    amount: BigInt(raw.amount),
    decimals: raw.decimals,
    program: raw.program === "token-2022" ? "token-2022" : "token",
    rentLamports: BigInt(raw.rentLamports),
    frozen: raw.frozen,
    extensions: {
      ...flags,
      ...(transferFee && { transferFee: { withheldAmount: BigInt(transferFee.withheldAmount) } }),
    },
    nft: {
      ...(raw.nft.supply !== undefined && { supply: BigInt(raw.nft.supply) }),
      ...(raw.nft.hasCollectionOrEditionMetadata !== undefined && {
        hasCollectionOrEditionMetadata: raw.nft.hasCollectionOrEditionMetadata,
      }),
    },
  };
}
