/**
 * Records the demo wallet's fixtures (src/fixtures/demo/*.json) from the live APIs:
 *
 *   pnpm run record:demo
 *
 * The wallet is synthetic: a made-up owner (DEMO_OWNER, nobody's wallet) holding real Solana mints,
 * picked so every Category and card state shows up. Everything about the mints is real and read
 * live: decimals, program and Token-2022 extensions from a Solana RPC; prices, pools and token info
 * from Coingecko onchain (GeckoTerminal); sale quotes from Jupiter `/build` with the demo owner as
 * the taker. Only the owner's token accounts are made up (their balances, frozen state and rent).
 *
 * Sources, by what is set in the environment (.env.local is read if present):
 *   COINGECKO_API_KEY  set: the Coingecko Pro API, as the app uses it (trades and top holders too).
 *                      unset: the public keyless GeckoTerminal API (same paths after /onchain, same
 *                      shapes, about 30 calls a minute, no trades or top holders) and the public
 *                      Coingecko API for SOL→USD.
 *   JUPITER_API_KEY    optional; keyless works at 0.5 requests a second.
 *   NEXT_PUBLIC_RPC_URL optional; defaults to the public mainnet RPC.
 * No key is ever written to the fixtures.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PublicKey } from "@solana/web3.js";
import { buildCards, confirmCard, type Address, type Card, type InstructionData } from "@/engine";
import {
  DEMO_OWNER,
  createFixtureAdapters,
  type MarketFixture,
  type QuotesFixture,
  type WalletFixture,
} from "@/adapters/fixture";
import { PRO_BATCH_LIMITS, PUBLIC_BATCH_LIMITS, createCoingeckoClient } from "@/adapters/coingecko/client";
import { RATE_LIMITED, readSellAllResponse, sellAllUrl } from "@/adapters/jupiter/build";
import type { SellQuoteJson } from "@/adapters/jupiter/wire";
import { readExtensions, type ParsedExtension } from "@/adapters/rpc/wallet-reader";

const FIXTURES = join(process.cwd(), "src/fixtures/demo");
const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

/**
 * One token account in the demo wallet. `usd` sets the balance from today's price (so the
 * Category holds when re-recorded); `tokens` sets it outright (for tokens whose price is fake).
 */
interface Holding {
  mint: Address;
  /** Why this mint is in the demo wallet: the Category or state it shows. */
  shows: string;
  usd?: number;
  tokens?: number;
  /** An empty account (zero balance). */
  empty?: true;
  /** The token's creator froze this account. */
  frozen?: true;
  /** Token-2022 account extensions beyond those the mint implies, e.g. a confidential balance. */
  accountExtensions?: string[];
  /** In demo mode its quote arrives late and fails twice before it comes through. */
  lateQuote?: true;
  /**
   * Opened recently, so funded at today's lower rent (SIMD-0437). Other accounts were opened
   * before the 2026 rent cut and still hold the old rent-exempt amount, as real old accounts do.
   */
  newAccount?: true;
}

/** Picked from live GeckoTerminal searches and new-pool lists, checked on mainnet (2026-12-11). */
const HOLDINGS: Holding[] = [
  // Protected tokens: never cards, counted under Keep.
  { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", shows: "Protected (USDC)", tokens: 12.5 },
  { mint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", shows: "Protected (JitoSOL)", tokens: 0.42 },

  // Worth keeping, Sellable and Dust: live tokens, sized by today's price.
  { mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", shows: "Worth keeping (JUP)", usd: 85 },
  { mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", shows: "Sellable (BONK)", usd: 3 },
  { mint: "2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv", shows: "Sellable, quote arrives late (PENGU)", usd: 6, lateQuote: true },
  {
    mint: "CqYoAdXwU2FT1Fpv1kds6fL5ZEXdjKt84GV2RJLpump",
    shows: "Sellable with a big price impact (FROGCEO: about $1.3k on offer)",
    usd: 40,
    newAccount: true,
  },
  { mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", shows: "Dust (WIF, a few tenths of a cent)", usd: 0.003 },

  // Scam: imitations, claim/airdrop wording, freeze authority with a low trust score.
  { mint: "USDC2yom19PGXYCNYSbj7K5je9shQLQ7wfDkcdXyqeB", shows: "Scam: imitates USDC (USDC-SOL)", tokens: 250 },
  {
    mint: "USDTj3botoChPKAoQKBpndkU3QiPkBqn65dNBNPC5QT",
    shows: "Scam: imitates USDT, freeze authority on (USDT-TON)",
    tokens: 500,
  },
  { mint: "CLAimEiDMuAzPbiS7tYHBRE5ohAmVY3QtL18LzHUp6k", shows: "Scam: claim wording (CLAIM)", tokens: 5000 },
  { mint: "CVukAHPBXzVGr5EyerzAuUWFrhcSYUpzBEjr962YJUzS", shows: "Scam: airdrop wording (Solana Airdrop, Token-2022)", tokens: 100_000, newAccount: true },
  {
    mint: "EL5Si83pXoQHyEUqaPDLPZvVgPCWcqwHti1qRwWzpump",
    shows: "Scam: freeze authority on and trust score 0 (GIFTMAS)",
    tokens: 1_000_000,
  },

  // Dead: a fake price on almost nothing on offer; no trade for years.
  {
    mint: "4pcoHHSgDP1N3mR1JWiaVZGxGuwnQxWdzfuKabYpSn4b",
    shows: "Dead: a $3+ price on under $1 on offer (Bonus🔥, Token-2022 spam)",
    tokens: 25,
  },
  { mint: "3bJ8xNFmLvMwpcR9FMtYjjo2AnLtAu37NB1FRgdX3jUs", shows: "Dead: no trade since 2024 (Visitor, Token-2022)", tokens: 1000 },
  {
    mint: "4hos4pdJYYgs3e9QJZKqsB5NCqAJVyEU9HKkmAQPjV9N",
    shows: "Dead once the quote is in: GeckoTerminal has no data and Jupiter no route (Token-2022)",
    tokens: 1500,
    newAccount: true,
  },

  // Keep only: frozen by the token's creator; Token-2022 rules that block closing.
  {
    mint: "EmRZ2XYJCwVQRejJYUiuMxZDDhqP2ycfE9HeivKtYPMt",
    shows: "Frozen holding (another Bonus🔥 copy; its creator kept the freeze authority)",
    tokens: 25,
    frozen: true,
  },
  {
    mint: "72puLt71H93Z9CzHuBRTwFpL4TG3WZUhnoCC7p8gxigu",
    shows: "Blocked Token-2022 holding (USDGO: confidential transfers; this account has a confidential balance)",
    tokens: 20,
    accountExtensions: ["confidentialTransferAccount"],
  },

  // Empty accounts: closed for their rent.
  { mint: "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr", shows: "Empty account (POPCAT)", empty: true },
  { mint: "DZ4zBZVVVV24G1YvPmVG5f4DY5wi5Z8v8t4xeiMVqVqo", shows: "Empty account (Bonus🔥 copy, Token-2022)", empty: true },
  { mint: "So11111111111111111111111111111111111111112", shows: "Empty account (wrapped SOL)", empty: true },
];

/** Rent-exempt minimum before the 2026 rent cut: (bytes + 128) × 6,960 lamports (2,039,280 for 165 bytes). */
const ACCOUNT_STORAGE_OVERHEAD = 128;
const LAMPORTS_PER_BYTE_BEFORE_RENT_CUT = 6_960;

/** Bytes each Token-2022 account extension takes, after its 4-byte type and length. */
const ACCOUNT_EXTENSION_BYTES: Record<string, number> = {
  immutableOwner: 0,
  transferFeeAmount: 8,
  transferHookAccount: 1,
  pausableAccount: 0,
  nonTransferableAccount: 0,
  confidentialTransferAccount: 295,
};
/** The account extension every holder's account gets when the mint has this extension. */
const ACCOUNT_EXTENSION_FOR_MINT: Record<string, string> = {
  transferFeeConfig: "transferFeeAmount",
  transferHook: "transferHookAccount",
  pausableConfig: "pausableAccount",
  nonTransferable: "nonTransferableAccount",
};

loadEnvLocal();
const RPC_URL = process.env.NEXT_PUBLIC_RPC_URL || "https://api.mainnet-beta.solana.com";
const COINGECKO_API_KEY = process.env.COINGECKO_API_KEY;
const JUPITER_API_KEY = process.env.JUPITER_API_KEY;

async function main() {
  const recordedAt = new Date();
  console.log(`Recording the demo wallet (${COINGECKO_API_KEY ? "Coingecko Pro API" : "public GeckoTerminal API"})`);

  const wallet = await recordWallet();
  const market = await recordMarket(wallet, recordedAt);
  const quotes = await recordQuotes(wallet, market);

  writeJson("wallet.json", wallet);
  writeJson("market.json", market);
  // Quotes are mostly instruction accounts: stored compact.
  writeJson("quotes.json", quotes, 0);
  await summarise({ wallet, market, quotes });
}

// ---------------------------------------------------------------------------
// The wallet: real mints read from the chain, synthetic token accounts of the demo owner.

interface MintAccount {
  owner: Address;
  data: { parsed?: { info: { decimals: number; supply: string; extensions?: ParsedExtension[] } } };
}

async function recordWallet(): Promise<WalletFixture> {
  const mints = HOLDINGS.map((holding) => holding.mint);
  const { value } = await rpc<{ value: (MintAccount | null)[] }>("getMultipleAccounts", [mints, { encoding: "jsonParsed" }]);
  const prices = HOLDINGS.some((holding) => holding.usd !== undefined)
    ? await coingecko.getTokenPrices(HOLDINGS.filter((holding) => holding.usd !== undefined).map((holding) => holding.mint))
    : {};

  const tokenAccounts: WalletFixture["tokenAccounts"] = [];
  for (const [i, holding] of HOLDINGS.entries()) {
    const account = value[i];
    const mint = account?.data.parsed?.info;
    if (!account || !mint) throw new Error(`${holding.mint} is not a mint on mainnet (${holding.shows})`);
    const program = account.owner === TOKEN_PROGRAM ? "token" : "token-2022";
    const mintExtensions = mint.extensions ?? [];
    const accountExtensions =
      program === "token"
        ? []
        : [
            "immutableOwner",
            ...mintExtensions.flatMap(({ extension }) => ACCOUNT_EXTENSION_FOR_MINT[extension] ?? []),
            ...(holding.accountExtensions ?? []),
          ];
    const size = program === "token"
      ? 165
      : 166 + accountExtensions.reduce((sum, extension) => sum + 4 + (ACCOUNT_EXTENSION_BYTES[extension] ?? 0), 0);
    const rentLamports = holding.newAccount
      ? await rpc<number>("getMinimumBalanceForRentExemption", [size])
      : (size + ACCOUNT_STORAGE_OVERHEAD) * LAMPORTS_PER_BYTE_BEFORE_RENT_CUT;

    tokenAccounts.push({
      address: associatedTokenAccount(holding.mint, account.owner),
      mint: holding.mint,
      amount: baseUnits(holding, mint.decimals, prices[holding.mint]?.priceUsd),
      decimals: mint.decimals,
      program,
      rentLamports: String(rentLamports),
      frozen: Boolean(holding.frozen),
      extensions: toJson(
        readExtensions(
          { owner: DEMO_OWNER, extensions: accountExtensions.map((extension) => ({ extension })) },
          { extensions: mintExtensions },
        ),
      ),
      nft: { supply: mint.supply },
    });
  }
  return { owner: DEMO_OWNER, tokenAccounts };
}

function associatedTokenAccount(mint: Address, tokenProgram: Address): Address {
  const [address] = PublicKey.findProgramAddressSync(
    [new PublicKey(DEMO_OWNER).toBuffer(), new PublicKey(tokenProgram).toBuffer(), new PublicKey(mint).toBuffer()],
    ATA_PROGRAM,
  );
  return address.toBase58();
}

function baseUnits(holding: Holding, decimals: number, priceUsd: number | undefined): string {
  if (holding.empty) return "0";
  let tokens = holding.tokens;
  if (holding.usd !== undefined) {
    if (!priceUsd) throw new Error(`No price today for ${holding.mint} (${holding.shows}); give it a fixed balance`);
    tokens = Number((holding.usd / priceUsd).toPrecision(4));
  }
  if (tokens === undefined) throw new Error(`Give ${holding.mint} a balance (${holding.shows})`);
  const [whole, fraction = ""] = tokens.toFixed(decimals).split(".");
  return BigInt(whole + fraction.padEnd(decimals, "0")).toString();
}

/** TokenExtensions with bigints as decimal strings, as the wallet fixture stores them. */
function toJson(extensions: ReturnType<typeof readExtensions>): WalletFixture["tokenAccounts"][number]["extensions"] {
  const { transferFee, ...rest } = extensions;
  return { ...rest, ...(transferFee && { transferFee: { withheldAmount: String(transferFee.withheldAmount) } }) };
}

// ---------------------------------------------------------------------------
// Market data: what the app's /api/coingecko routes would answer for each card's mint.

const coingecko = createCoingeckoClient(
  COINGECKO_API_KEY ? proGet : throttled(publicGet, 2_100),
  COINGECKO_API_KEY ? PRO_BATCH_LIMITS : PUBLIC_BATCH_LIMITS,
);

async function proGet(pathAndQuery: string): Promise<unknown> {
  return getJson(`https://pro-api.coingecko.com/api/v3${pathAndQuery}`, { "x-cg-pro-api-key": COINGECKO_API_KEY! });
}

/** The public APIs serve the Pro onchain paths under api.geckoterminal.com, and /simple/price keyless. */
async function publicGet(pathAndQuery: string): Promise<unknown> {
  if (pathAndQuery.startsWith("/onchain/")) {
    return getJson(`https://api.geckoterminal.com/api/v2${pathAndQuery.slice("/onchain".length)}`);
  }
  return getJson(`https://api.coingecko.com/api/v3${pathAndQuery}`);
}

async function recordMarket(wallet: WalletFixture, recordedAt: Date): Promise<MarketFixture> {
  const { wallet: reader } = createFixtureAdapters({ wallet, market: { solUsd: 0, tokens: {} }, quotes: { quotes: {} } });
  const mints = await cardMints(reader);
  const [prices, pools, solUsd] = [
    await coingecko.getTokenPrices(mints),
    await coingecko.getTopPools(mints),
    await coingecko.getSolUsdPrice(),
  ];
  const tokens: MarketFixture["tokens"] = {};
  for (const mint of mints) {
    const info = await coingecko.getTokenInfo(mint);
    // Per-token trades and top holders are Pro (Analyst) only.
    const trades = COINGECKO_API_KEY && pools[mint] ? await coingecko.getRecentTrades(mint) : [];
    const holders = COINGECKO_API_KEY && info ? await coingecko.getTopHolders(mint) : undefined;
    const price = prices[mint];
    tokens[mint] = {
      info,
      priceUsd: price?.priceUsd ?? null,
      ...(price?.lastTradeAt && { lastTradeAt: price.lastTradeAt }),
      pools: pools[mint] ? [pools[mint]] : [],
      trades,
      ...(holders && { holders }),
    };
  }
  return {
    recordedAt: recordedAt.toISOString(),
    source: COINGECKO_API_KEY ? "Coingecko Pro API (onchain)" : "GeckoTerminal public API; SOL price from the Coingecko public API",
    solUsd,
    tokens,
  } as MarketFixture;
}

/** Mints that get a card: not empty, not Protected, not an NFT (as the engine decides). */
async function cardMints(reader: ReturnType<typeof createFixtureAdapters>["wallet"]): Promise<Address[]> {
  const market = createFixtureAdapters({ wallet: { owner: DEMO_OWNER, tokenAccounts: [] }, market: { solUsd: 1, tokens: {} }, quotes: { quotes: {} } }).market;
  const view = await buildCards({ owner: DEMO_OWNER, wallet: reader, market });
  return [...new Set(view.cards.map((card) => card.mint))];
}

// ---------------------------------------------------------------------------
// Quotes: Jupiter /build for every card the engine would ask about (Provisional ones).

async function recordQuotes(wallet: WalletFixture, market: MarketFixture): Promise<QuotesFixture> {
  const { wallet: reader, market: data } = createFixtureAdapters({ wallet, market, quotes: { quotes: {} } });
  const view = await buildCards({ owner: DEMO_OWNER, wallet: reader, market: data, now: new Date(market.recordedAt!) });
  const quotes: QuotesFixture["quotes"] = {};
  for (const card of view.cards.filter((c) => c.category?.provisional)) {
    const quote = await jupiterQuote(card);
    if (quote) quotes[card.mint] = trimLookupTables(quote);
    else console.log(`  no route for ${card.symbol}`);
  }
  return {
    _note:
      "Recorded from Jupiter GET /swap/v2/build with the demo owner as taker. Lookup tables are trimmed to the addresses the instructions use; their indexes no longer match the chain, which is fine because demo mode never sends.",
    quotes,
    late: HOLDINGS.filter((holding) => holding.lateQuote).map((holding) => holding.mint),
  } as QuotesFixture;
}

const jupiterQuote = throttled(async (card: Card): Promise<SellQuoteJson | null> => {
  const amount = card.amount.toString();
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(sellAllUrl(DEMO_OWNER, card.mint, amount), {
      headers: { accept: "application/json", ...(JUPITER_API_KEY && { "x-api-key": JUPITER_API_KEY }) },
    });
    try {
      return await readSellAllResponse(response, amount);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.startsWith(RATE_LIMITED) || attempt >= 5) throw error;
      await pause(Number(message.slice(RATE_LIMITED.length)) * 1000);
    }
  }
}, 2_100);

/** Keeps only the lookup table entries the instructions use, so the fixture stays small. */
function trimLookupTables(quote: SellQuoteJson): SellQuoteJson {
  const instructions: InstructionData[] = [
    ...quote.computeBudgetInstructions,
    ...quote.setupInstructions,
    quote.swapInstruction,
    ...(quote.cleanupInstruction ? [quote.cleanupInstruction] : []),
    ...quote.otherInstructions,
  ];
  const used = new Set(instructions.flatMap((ix) => [ix.programId, ...ix.accounts.map((a) => a.pubkey)]));
  const addressLookupTables = Object.fromEntries(
    Object.entries(quote.addressLookupTables)
      .map(([table, addresses]) => [table, addresses.filter((address) => used.has(address))] as const)
      .filter(([, addresses]) => addresses.length > 0),
  );
  return { ...quote, addressLookupTables };
}

// ---------------------------------------------------------------------------

/** What each card turned out to be, so a re-recording that shifts a Category is noticed. */
async function summarise(fixtures: { wallet: WalletFixture; market: MarketFixture; quotes: QuotesFixture }) {
  const { wallet, market, quoter } = createFixtureAdapters(fixtures);
  const view = await buildCards({ owner: DEMO_OWNER, wallet, market, now: new Date(fixtures.market.recordedAt!) });
  const cards = await Promise.all(view.cards.map((card) => confirmCard({ owner: DEMO_OWNER, card, quoter, solUsd: view.solUsd })));
  console.log(`\nSOL = $${view.solUsd}`);
  for (const card of cards) {
    const verdict = card.keepOnly ? `keep only (${card.keepOnly.reason})` : card.category?.name;
    console.log(`  ${card.symbol.padEnd(12)} ${String(verdict).padEnd(22)} ${card.reason}`);
  }
  console.log(`  Junk pile: ${view.junkPile?.accounts.length ?? 0}; empty accounts: ${view.emptyAccounts.length}; protected: ${view.protectedTokens.length}`);
  const missing = ["scam", "dead", "dust", "sellable", "worth-keeping"].filter(
    (name) => !cards.some((card) => card.category?.name === name),
  );
  if (missing.length > 0) console.warn(`\nMissing categories: ${missing.join(", ")}. Adjust HOLDINGS and record again.`);
}

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const body = (await getJson(RPC_URL, {}, { jsonrpc: "2.0", id: 1, method, params })) as { result?: T; error?: { message: string } };
  if (body.error) throw new Error(`RPC ${method}: ${body.error.message}`);
  return body.result as T;
}

/** GET (or POST with a body) JSON; null on 404; retries rate limits a few times. */
async function getJson(url: string, headers: Record<string, string> = {}, post?: unknown): Promise<unknown> {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, {
      method: post ? "POST" : "GET",
      headers: { accept: "application/json", ...(post !== undefined && { "content-type": "application/json" }), ...headers },
      ...(post !== undefined && { body: JSON.stringify(post) }),
    });
    if (response.status === 404) return null;
    if (response.status === 429 && attempt < 6) {
      await pause(attempt * 10_000);
      continue;
    }
    if (!response.ok) throw new Error(`${new URL(url).host} responded ${response.status} for ${new URL(url).pathname}`);
    return response.json();
  }
}

/** Runs calls one at a time, at least `gapMs` apart. */
function throttled<A extends unknown[], R>(fn: (...args: A) => Promise<R>, gapMs: number): (...args: A) => Promise<R> {
  let last = 0;
  let queue: Promise<unknown> = Promise.resolve();
  return (...args) => {
    const run = queue.then(async () => {
      await pause(Math.max(0, last + gapMs - Date.now()));
      try {
        return await fn(...args);
      } finally {
        last = Date.now();
      }
    });
    queue = run.catch(() => undefined);
    return run;
  };
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function writeJson(name: string, value: unknown, indent = 1) {
  writeFileSync(join(FIXTURES, name), `${JSON.stringify(value, null, indent || undefined)}\n`);
  console.log(`wrote src/fixtures/demo/${name}`);
}

/** Reads .env.local (KEY=value lines) without overriding what the environment already sets. */
function loadEnvLocal() {
  const path = join(process.cwd(), ".env.local");
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const match = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^["']|["']$/g, "");
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
