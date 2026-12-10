/**
 * Fixture adapters: implement the engine's three ports from recorded fixture files.
 * They drive demo mode (`?demo=1`) and the engine tests.
 */
import type {
  Address,
  MarketData,
  Pool,
  SellQuote,
  SwapQuoter,
  TokenAccount,
  TokenInfo,
  Trade,
  WalletReader,
} from "@/engine";
import demoWallet from "@/fixtures/demo/wallet.json";
import demoMarket from "@/fixtures/demo/market.json";
import demoQuotes from "@/fixtures/demo/quotes.json";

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
  quotes: Record<Address, Omit<SellQuote, "inAmount" | "outLamports" | "minOutLamports"> & {
    inAmount: string;
    outLamports: string;
    minOutLamports: string;
  }>;
}

export const DEMO_OWNER: Address = demoWallet.owner;

export function createFixtureAdapters(fixtures: {
  wallet: WalletFixture;
  market: MarketFixture;
  quotes: QuotesFixture;
}): { wallet: WalletReader; market: MarketData; quoter: SwapQuoter } {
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
      if (!quote) return null;
      return {
        ...quote,
        inAmount: BigInt(quote.inAmount),
        outLamports: BigInt(quote.outLamports),
        minOutLamports: BigInt(quote.minOutLamports),
      };
    },
  };

  return { wallet, market, quoter };
}

/** Adapters for the tiny synthetic demo wallet. */
export function createDemoAdapters() {
  return createFixtureAdapters({
    wallet: demoWallet,
    market: demoMarket as MarketFixture,
    quotes: demoQuotes as QuotesFixture,
  });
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
