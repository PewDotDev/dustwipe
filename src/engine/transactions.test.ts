import { describe, expect, it } from "vitest";
import {
  applyQueueEvent,
  assertSafePlan,
  buildCards,
  buildTransactions,
  confirmCard,
  explainFailure,
  approveTransactions,
  closesAfterFailedSales,
  prepareTransactions,
  retryOf,
  reviewQueue,
  startQueue,
  type Chain,
  type SendOutcome,
  type CleanupView,
  type InstructionData,
  type PriorityFees,
  type QueueEvent,
  type SentTransaction,
  type SwapQuoter,
  withSimulatedComputeUnits,
} from "./index";
import { AddressLookupTableAccount, PublicKey, TransactionInstruction, TransactionMessage } from "@solana/web3.js";
import {
  DEMO_OWNER,
  createFixtureAdapters,
  loadDemoFixtures,
  recordedAt,
  type MarketFixture,
  type QuotesFixture,
  type WalletFixture,
} from "../adapters/fixture";

type AccountFixture = WalletFixture["tokenAccounts"][number];
type TokenMarket = MarketFixture["tokens"][string];
type QuoteFixture = QuotesFixture["quotes"][string];

/** A real-looking address, so web3.js can compile the transactions (it rejects made-up names). */
const key = (seed: number) => new PublicKey(new Uint8Array(32).fill(seed)).toBase58();
const OWNER = key(1);
const NOW = new Date("2026-12-10T12:00:00Z");
const RENT = 2_039_280n;

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";

/** No recent priority fees anywhere. */
const quietFees: PriorityFees = { getRecentPrioritizationFees: async () => [] };
/** Jupiter has no route for anything: for plans without Sells. */
const noQuotes: SwapQuoter = { quoteSellAll: async () => null };

/** A scam airdrop: always burned. */
function scamToken(mint: string): TokenMarket {
  return {
    info: { mint, name: "Claim your airdrop", symbol: "CLAIM", gtScore: 75, freezeAuthority: false },
    priceUsd: 0.5,
    lastTradeAt: new Date(NOW.getTime() - 24 * 60 * 60 * 1000).toISOString(),
    pools: [{ address: `${mint}Pool`, name: "TOKEN / SOL", liquidityUsd: 250_000 }],
    trades: [],
  };
}

function account(mint: string, overrides: Partial<AccountFixture> = {}): AccountFixture {
  return {
    address: `${mint}Account`,
    mint,
    amount: "10000000",
    decimals: 6,
    program: "token",
    rentLamports: RENT.toString(),
    frozen: false,
    extensions: {},
    nft: { supply: "1000000000000" },
    ...overrides,
  };
}

interface Holding {
  token?: TokenMarket;
  account?: Partial<AccountFixture>;
  /** What Jupiter /build answers for selling the whole holding. */
  quote?: QuoteFixture;
}

async function wallet(holdings: Record<string, Holding>) {
  const entries = Object.entries(holdings);
  const { wallet, market, quoter } = createFixtureAdapters({
    wallet: { owner: OWNER, tokenAccounts: entries.map(([mint, h]) => account(mint, h.account)) },
    market: {
      solUsd: 150,
      tokens: Object.fromEntries(entries.filter(([, h]) => h.token).map(([mint, h]) => [mint, h.token!])),
    },
    quotes: { quotes: Object.fromEntries(entries.filter(([, h]) => h.quote).map(([mint, h]) => [mint, h.quote!])) },
  });
  const view = await buildCards({ owner: OWNER, wallet, market, now: NOW });
  const cards = await Promise.all(
    view.cards.map((card) => confirmCard({ owner: OWNER, card, quoter, solUsd: view.solUsd })),
  );
  return { view, cards, quoter };
}

const accountOf = (mint: string) => `${mint}Account`;
const remove = (mint: string): QueueEvent => ({ type: "remove", account: accountOf(mint) });

function reviewOf(view: CleanupView, cards: CleanupView["cards"], events: QueueEvent[]) {
  return reviewQueue(events.reduce(applyQueueEvent, startQueue(view)), view, cards);
}

/** Little-endian u64, as SPL Token instruction data carries amounts. */
function u64(value: bigint): number[] {
  return Array.from({ length: 8 }, (_, i) => Number((value >> BigInt(8 * i)) & 0xffn));
}

const bytes = (ix: InstructionData) => Array.from(Buffer.from(ix.data, "base64"));
const keys = (ix: InstructionData) => ix.accounts.map(({ pubkey, isSigner, isWritable }) => ({ pubkey, isSigner, isWritable }));
/** The instructions that aren't compute-budget settings. */
const work = (ixs: InstructionData[]) => ixs.filter((ix) => ix.programId !== COMPUTE_BUDGET_PROGRAM);

describe("Burn & reclaim transactions", () => {
  it("burns the whole balance, then closes the account with its rent going back to the owner", async () => {
    const { view, cards } = await wallet({ Scam: { token: scamToken("Scam") } });
    const review = reviewOf(view, cards, [remove("Scam")]);

    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees, quoter: noQuotes });

    expect(plan.transactions).toHaveLength(1);
    const [burn, close] = work(plan.transactions[0].instructions);
    expect(burn.programId).toBe(TOKEN_PROGRAM);
    // BurnChecked (15): amount, decimals.
    expect(bytes(burn)).toEqual([15, ...u64(10_000_000n), 6]);
    expect(keys(burn)).toEqual([
      { pubkey: accountOf("Scam"), isSigner: false, isWritable: true },
      { pubkey: "Scam", isSigner: false, isWritable: true },
      { pubkey: OWNER, isSigner: true, isWritable: false },
    ]);
    expect(close.programId).toBe(TOKEN_PROGRAM);
    // CloseAccount (9): account, destination, authority.
    expect(bytes(close)).toEqual([9]);
    expect(keys(close)).toEqual([
      { pubkey: accountOf("Scam"), isSigner: false, isWritable: true },
      { pubkey: OWNER, isSigner: false, isWritable: true },
      { pubkey: OWNER, isSigner: true, isWritable: false },
    ]);
    expect(plan.transactions[0].label).toBe("Burn & reclaim 1 token");
  });
});

describe("the program each instruction goes to", () => {
  it("is each account's own program, Token or Token-2022", async () => {
    const { view, cards } = await wallet({
      Old: { token: scamToken("Old") },
      New: { token: scamToken("New"), account: { program: "token-2022" } },
    });
    const review = reviewOf(view, cards, [remove("Old"), remove("New")]);

    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees, quoter: noQuotes });

    const programOf = (mint: string) =>
      new Set(
        plan.transactions
          .flatMap((tx) => work(tx.instructions))
          .filter((ix) => ix.accounts[0].pubkey === accountOf(mint))
          .map((ix) => ix.programId),
      );
    expect(programOf("Old")).toEqual(new Set([TOKEN_PROGRAM]));
    expect(programOf("New")).toEqual(new Set([TOKEN_2022_PROGRAM]));
  });
});

describe("Close transactions", () => {
  it("close an empty account the token's creator froze (only a frozen account with a balance is stuck)", async () => {
    const { view, cards } = await wallet({
      Frozen: { account: { amount: "0", frozen: true } },
      FrozenFull: { token: scamToken("FrozenFull"), account: { frozen: true } },
    });
    const review = reviewOf(view, cards, []);

    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees, quoter: noQuotes });

    expect(review.close.accounts.map((empty) => empty.account)).toEqual([accountOf("Frozen")]);
    expect(review.cantRemove.cards.map((card) => card.account)).toEqual([accountOf("FrozenFull")]);
    expect(plan.transactions.map((tx) => ({ label: tx.label, holdings: tx.holdings }))).toEqual([
      { label: "Close 1 empty account", holdings: [accountOf("Frozen")] },
    ]);
  });

  it("close each empty account with its own program, rent going back to the owner", async () => {
    const { view, cards } = await wallet({
      Empty1: { account: { amount: "0" } },
      Empty2: { account: { amount: "0", program: "token-2022" } },
    });
    const review = reviewOf(view, cards, []);

    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees, quoter: noQuotes });

    expect(plan.transactions).toHaveLength(1);
    expect(plan.transactions[0].label).toBe("Close 2 empty accounts");
    const closes = work(plan.transactions[0].instructions);
    expect(closes.map((ix) => ({ programId: ix.programId, data: bytes(ix), keys: keys(ix) }))).toEqual([
      {
        programId: TOKEN_PROGRAM,
        data: [9],
        keys: [
          { pubkey: accountOf("Empty1"), isSigner: false, isWritable: true },
          { pubkey: OWNER, isSigner: false, isWritable: true },
          { pubkey: OWNER, isSigner: true, isWritable: false },
        ],
      },
      {
        programId: TOKEN_2022_PROGRAM,
        data: [9],
        keys: [
          { pubkey: accountOf("Empty2"), isSigner: false, isWritable: true },
          { pubkey: OWNER, isSigner: false, isWritable: true },
          { pubkey: OWNER, isSigner: true, isWritable: false },
        ],
      },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Sells: one Jupiter /build swap per transaction, assembled by Dustwipe (ADR 0001)

const JUPITER = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const SYSTEM = "11111111111111111111111111111111";
const WSOL = "So11111111111111111111111111111111111111112";
/** The owner's wrapped-SOL account, where Jupiter's swap delivers before unwrapping to the wallet. */
const OWNER_WSOL = key(3);
const EVENT_AUTHORITY = "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf";
/** Jupiter `route_v2`: sha256("global:route_v2")[0..8]. */
const ROUTE_V2 = [0xbb, 0x64, 0xfa, 0xcc, 0x31, 0xc4, 0xaf, 0x14];

const u16 = (value: number) => [value & 0xff, value >> 8];
const u32 = (value: number) => [...u16(value & 0xffff), ...u16(value >>> 16)];
const meta = (pubkey: string, isSigner: boolean, isWritable: boolean) => ({ pubkey, isSigner, isWritable });

interface SwapOptions {
  outLamports?: bigint;
  /** Where the SOL goes; the owner's own wrapped-SOL account unless a test says otherwise. */
  destination?: string;
  platformFeeBps?: number;
  /** Pool accounts the route passes through (each adds 32 bytes unless a lookup table has it). */
  pools?: string[];
  addressLookupTables?: Record<string, string[]>;
  /** A tag folded into the route data, to tell two quotes apart. */
  tag?: number;
  /** Extra route-plan bytes, to make the swap exactly as big as a test needs. */
  padding?: number;
}

/** A Jupiter /build answer for selling a whole holding to SOL, shaped like a real one (route_v2). */
function sellQuote(mint: string, holding: string, amount: bigint, options: SwapOptions = {}): QuoteFixture {
  const { outLamports = 30_000_000n, destination = OWNER_WSOL, platformFeeBps = 0, pools = [], tag = 0, padding = 0 } = options;
  const routePlan = [tag, ...new Array<number>(padding).fill(0)];
  const data = [...ROUTE_V2, ...u64(amount), ...u64(outLamports), ...u16(50), ...u16(platformFeeBps), ...u16(0), ...u32(routePlan.length), ...routePlan];
  return {
    inputMint: mint,
    inAmount: amount.toString(),
    outLamports: outLamports.toString(),
    minOutLamports: ((outLamports * 995n) / 1000n).toString(),
    priceImpact: 0.001,
    // Jupiter's own compute-unit price; Dustwipe sets its own.
    computeBudgetInstructions: [{ programId: COMPUTE_BUDGET_PROGRAM, accounts: [], data: Buffer.from([3, ...u64(11_428n)]).toString("base64") }],
    setupInstructions: [
      {
        programId: ATA_PROGRAM,
        accounts: [meta(OWNER, true, true), meta(OWNER_WSOL, false, true), meta(OWNER, false, false), meta(WSOL, false, false), meta(SYSTEM, false, false), meta(TOKEN_PROGRAM, false, false)],
        data: Buffer.from([1]).toString("base64"),
      },
    ],
    swapInstruction: {
      programId: JUPITER,
      accounts: [
        meta(OWNER, true, false),
        meta(holding, false, true),
        meta(destination, false, true),
        meta(mint, false, false),
        meta(WSOL, false, false),
        meta(TOKEN_PROGRAM, false, false),
        meta(TOKEN_PROGRAM, false, false),
        meta(JUPITER, false, false), // no separate destination account
        meta(EVENT_AUTHORITY, false, false),
        meta(JUPITER, false, false),
        ...pools.map((pool) => meta(pool, false, true)),
      ],
      data: Buffer.from(data).toString("base64"),
    },
    cleanupInstruction: {
      programId: TOKEN_PROGRAM,
      accounts: [meta(OWNER_WSOL, false, true), meta(OWNER, false, true), meta(OWNER, true, false)],
      data: Buffer.from([9]).toString("base64"),
    },
    otherInstructions: [],
    addressLookupTables: options.addressLookupTables ?? {},
  };
}

/** A token worth selling: a healthy market and a quote that beats burning. */
function liveToken(mint: string): TokenMarket {
  return { ...scamToken(mint), info: { mint, name: `${mint} Token`, symbol: mint.slice(0, 4).toUpperCase(), gtScore: 75, freezeAuthority: false } };
}

const sellable = (mint: string, options: SwapOptions = {}, account: Partial<AccountFixture> = {}): Holding => ({
  token: liveToken(mint),
  account,
  quote: sellQuote(mint, account.address ?? accountOf(mint), BigInt(account.amount ?? "10000000"), options),
});

/** The fixture quoter answering from `quotes` (none: nobody buys), recording what it was asked. */
function recordingQuoter(quotes: Record<string, QuoteFixture>) {
  const asked: { mint: string; fresh?: boolean }[] = [];
  const fixture = createFixtureAdapters({
    wallet: { owner: OWNER, tokenAccounts: [] },
    market: { solUsd: 150, tokens: {} },
    quotes: { quotes },
  }).quoter;
  const quoter: SwapQuoter = {
    async quoteSellAll(request) {
      asked.push({ mint: request.mint, fresh: request.fresh });
      return fixture.quoteSellAll(request);
    },
  };
  return { quoter, asked };
}

const summary = (ix: InstructionData) => ({ programId: ix.programId, data: bytes(ix), keys: keys(ix) });

describe("Sell transactions", () => {
  /** Route bytes that, with 20 pools, leave 6 bytes free: a close takes 7. */
  const PADDING = 25;
  it("sell each holding in a transaction of its own: Jupiter's swap to SOL, then the emptied account closed to the owner", async () => {
    const { view, cards, quoter } = await wallet({ Alpha: sellable("Alpha") });
    const review = reviewOf(view, cards, [remove("Alpha")]);

    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees, quoter });

    expect(plan.transactions).toHaveLength(1);
    const [sell] = plan.transactions;
    expect(sell).toMatchObject({ kind: "sell", label: "Sell ALPH", holdings: [accountOf("Alpha")] });
    const [createWsol, swap, close, unwrap] = work(sell.instructions);
    expect(createWsol.programId).toBe(ATA_PROGRAM);
    expect(swap.programId).toBe(JUPITER);
    expect(summary(close)).toEqual({
      programId: TOKEN_PROGRAM,
      data: [9],
      keys: [meta(accountOf("Alpha"), false, true), meta(OWNER, false, true), meta(OWNER, true, false)],
    });
    expect(summary(unwrap)).toMatchObject({ programId: TOKEN_PROGRAM, data: [9], keys: [meta(OWNER_WSOL, false, true), meta(OWNER, false, true), meta(OWNER, true, false)] });
    expect(work(sell.instructions)).toHaveLength(4);
  });

  it("use a quote fetched fresh when the plan is built, not the one the card was judged on", async () => {
    const { view, cards } = await wallet({ Alpha: sellable("Alpha") });
    const fresh = sellQuote("Alpha", accountOf("Alpha"), 10_000_000n, { outLamports: 29_000_000n, tag: 7 });
    const { quoter, asked } = recordingQuoter({ Alpha: fresh });

    const plan = await buildTransactions({ owner: OWNER, review: reviewOf(view, cards, [remove("Alpha")]), fees: quietFees, quoter });

    expect(asked).toEqual([{ mint: "Alpha", fresh: true }]);
    const swap = plan.transactions[0].instructions.find((ix) => ix.programId === JUPITER)!;
    expect(swap.data).toBe(fresh.swapInstruction.data);
  });

  it("replace Jupiter's compute-unit price with Dustwipe's priority fee, before simulation at the maximum limit", async () => {
    const { view, cards, quoter } = await wallet({ Alpha: sellable("Alpha") });
    const fees: PriorityFees = { getRecentPrioritizationFees: async () => [10, 20, 30, 40] };

    const plan = await buildTransactions({ owner: OWNER, review: reviewOf(view, cards, [remove("Alpha")]), fees, quoter });

    const budget = plan.transactions[0].instructions.filter((ix) => ix.programId === COMPUTE_BUDGET_PROGRAM).map(bytes);
    // SetComputeUnitLimit 1,400,000; SetComputeUnitPrice at the 75th percentile (30), not Jupiter's 11,428.
    expect(budget).toEqual([
      [2, ...u64(1_400_000n).slice(0, 4)],
      [3, ...u64(30n)],
    ]);
    // 5,000 base + ceil(30 × 1,400,000 / 1,000,000).
    expect(plan.transactions[0].feeLamports).toBe(5_042n);
  });

  it("leave out a Sell nobody will buy any more, or whose price can't be fetched, with a plain reason; the rest still goes ahead", async () => {
    const { view, cards } = await wallet({
      Alpha: sellable("Alpha"),
      Beta: sellable("Beta"),
      Scam: { token: scamToken("Scam") },
    });
    const flaky: SwapQuoter = {
      quoteSellAll: async ({ mint }) => {
        if (mint === "Alpha") return null;
        throw new Error("429 Too Many Requests");
      },
    };

    const plan = await buildTransactions({
      owner: OWNER,
      review: reviewOf(view, cards, [remove("Alpha"), remove("Beta"), remove("Scam")]),
      fees: quietFees,
      quoter: flaky,
    });

    expect(plan.transactions.map((tx) => tx.label)).toEqual(["Burn & reclaim 1 token"]);
    expect(plan.leftOut).toEqual([
      { accounts: [accountOf("Alpha")], reason: expect.stringMatching(/nobody is buying/i) },
      { accounts: [accountOf("Beta")], reason: expect.stringMatching(/try again/i) },
    ]);
  });

  it("put the close in the burn/close batch, sent after the sale, when the route leaves no room for it", async () => {
    // A route through enough pools that the swap alone leaves less room than a close takes.
    const pools = Array.from({ length: 20 }, (_, i) => key(100 + i));
    const holdings = {
      [key(20)]: sellable(key(20), { pools, padding: PADDING }, { address: key(21) }),
      [key(22)]: { token: scamToken(key(22)), account: { address: key(23) } },
    };
    const { view, cards, quoter } = await wallet(holdings);
    const review = reviewOf(view, cards, [
      { type: "remove", account: key(21) },
      { type: "remove", account: key(23) },
    ]);

    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees, quoter });

    const [sell, burn, closeAfter] = plan.transactions;
    expect(sell.kind).toBe("sell");
    expect(work(sell.instructions).filter((ix) => ix.accounts[0]?.pubkey === key(21))).toEqual([]);
    expect(burn).toMatchObject({ label: "Burn & reclaim 1 token", holdings: [key(23)] });
    expect(burn.afterSale).toBeFalsy();
    expect(closeAfter).toMatchObject({ label: "Close 1 sold token's account", holdings: [key(21)], afterSale: true });
    expect(work(closeAfter.instructions).map(summary)).toEqual([
      { programId: TOKEN_PROGRAM, data: [9], keys: [meta(key(21), false, true), meta(OWNER, false, true), meta(OWNER, true, false)] },
    ]);
    for (const tx of plan.transactions) {
      expect(serializedSize(tx.instructions, tx.addressLookupTables)).toBeLessThanOrEqual(1232);
    }
    // With the close it would not have fitted.
    const swap = work(sell.instructions);
    expect(serializedSize([...withBudget(swap.slice(0, 2)), ...work(closeAfter.instructions), ...swap.slice(2)])).toBe(1233);
  });

  it("count accounts a lookup table supplies by their index, so a long route still has room for the close", async () => {
    const pools = Array.from({ length: 20 }, (_, i) => key(100 + i));
    const { view, cards, quoter } = await wallet({
      [key(20)]: sellable(key(20), { pools, padding: PADDING, addressLookupTables: { [key(99)]: pools } }, { address: key(21) }),
    });

    const plan = await buildTransactions({ owner: OWNER, review: reviewOf(view, cards, [{ type: "remove", account: key(21) }]), fees: quietFees, quoter });

    expect(plan.transactions).toHaveLength(1);
    const [sell] = plan.transactions;
    expect(work(sell.instructions).some((ix) => ix.accounts[0]?.pubkey === key(21) && bytes(ix)[0] === 9)).toBe(true);
    expect(serializedSize(sell.instructions, sell.addressLookupTables)).toBeLessThanOrEqual(1232);
  });

  it("move a Token-2022 holding's withheld fees into the mint before closing it after the sale", async () => {
    const { view, cards, quoter } = await wallet({
      Fee: sellable("Fee", {}, { program: "token-2022", extensions: { transferFee: { withheldAmount: "500" } } }),
    });

    const plan = await buildTransactions({ owner: OWNER, review: reviewOf(view, cards, [remove("Fee")]), fees: quietFees, quoter });

    const steps = work(plan.transactions[0].instructions).map((ix) => `${ix.programId === JUPITER ? "swap" : bytes(ix).slice(0, 2).join(",")}`);
    expect(steps).toEqual(["1", "swap", "26,4", "9", "9"]);
  });

  it("don't close the owner's empty wrapped-SOL account separately when a sale's unwrap closes it", async () => {
    const { view, cards, quoter } = await wallet({
      Alpha: sellable("Alpha"),
      [WSOL]: { account: { address: OWNER_WSOL, amount: "0" } },
      Empty: { account: { amount: "0" } },
    });

    const plan = await buildTransactions({ owner: OWNER, review: reviewOf(view, cards, [remove("Alpha")]), fees: quietFees, quoter });

    expect(plan.transactions.map((tx) => tx.label)).toEqual(["Sell ALPH", "Close 1 empty account"]);
    expect(plan.transactions[1].holdings).toEqual([accountOf("Empty")]);
  });
});

describe("holdings that are never sold", () => {
  it("are Scam holdings and holdings with a transfer hook, even if a review lists them as Sells: Jupiter isn't even asked", async () => {
    const { view, cards } = await wallet({
      Scam: { token: scamToken("Scam"), quote: sellQuote("Scam", accountOf("Scam"), 10_000_000n) },
      Hooked: sellable("Hooked", {}, { program: "token-2022", extensions: { transferHook: true } }),
      Soulbound: sellable("Soulbound", {}, { program: "token-2022", extensions: { nonTransferable: true } }),
    });
    const review = reviewOf(view, cards, []);
    // Force them into the Sell row, as a buggy screen might.
    const tampered = {
      ...review,
      sell: { ...review.sell, items: cards.map((card) => ({ account: card.account, card, backLamports: card.rentLamports })) },
    };
    const { quoter, asked } = recordingQuoter({
      Scam: sellQuote("Scam", accountOf("Scam"), 10_000_000n),
      Hooked: sellQuote("Hooked", accountOf("Hooked"), 10_000_000n),
      Soulbound: sellQuote("Soulbound", accountOf("Soulbound"), 10_000_000n),
    });

    const plan = await buildTransactions({ owner: OWNER, review: tampered, fees: quietFees, quoter });

    expect(asked).toEqual([]);
    expect(plan.transactions).toEqual([]);
    expect(plan.leftOut).toEqual([
      { accounts: [accountOf("Scam")], reason: "Selling disabled for your safety." },
      { accounts: [accountOf("Hooked")], reason: expect.stringMatching(/rules/) },
      { accounts: [accountOf("Soulbound")], reason: expect.stringMatching(/rules/) },
    ]);
  });
});

describe("compute unit limits from simulation", () => {
  const limitOf = (ixs: InstructionData[]) => {
    const limit = bytes(ixs.find((ix) => ix.programId === COMPUTE_BUDGET_PROGRAM && bytes(ix)[0] === 2)!);
    return limit.slice(1).reduceRight((n, byte) => n * 256 + byte, 0);
  };
  const priceOf = (ixs: InstructionData[]) => {
    const price = bytes(ixs.find((ix) => ix.programId === COMPUTE_BUDGET_PROGRAM && bytes(ix)[0] === 3)!);
    return price.slice(1).reduceRight((n, byte) => n * 256n + BigInt(byte), 0n);
  };

  it("are what each transaction used in simulation plus 20%, and the priority fee is re-priced for them", async () => {
    const { view, cards, quoter } = await wallet({ Alpha: sellable("Alpha"), Scam: { token: scamToken("Scam") } });
    const fees: PriorityFees = { getRecentPrioritizationFees: async () => [200] };
    const plan = await buildTransactions({ owner: OWNER, review: reviewOf(view, cards, [remove("Alpha"), remove("Scam")]), fees, quoter });

    const fitted = withSimulatedComputeUnits(plan, [183_412, 3_051]);

    expect(fitted.transactions.map((tx) => limitOf(tx.instructions))).toEqual([220_095, 3_662]);
    expect(fitted.transactions.map((tx) => priceOf(tx.instructions))).toEqual([200n, 200n]);
    // 5,000 base + ceil(200 × 220,095 / 1,000,000) = 5,045; 5,000 + ceil(200 × 3,662 / 1,000,000) = 5,001.
    expect(fitted.transactions.map((tx) => tx.feeLamports)).toEqual([5_045n, 5_001n]);
    // Everything else stays as built.
    expect(fitted.transactions.map((tx) => work(tx.instructions))).toEqual(plan.transactions.map((tx) => work(tx.instructions)));
    expect(fitted.leftOut).toEqual(plan.leftOut);
  });

  it("keep the priority fee under the cap when the limit shrinks, and never go above the maximum", async () => {
    const { view, cards, quoter } = await wallet({ Alpha: sellable("Alpha") });
    const busy: PriorityFees = { getRecentPrioritizationFees: async () => [1_000_000] };
    const plan = await buildTransactions({ owner: OWNER, review: reviewOf(view, cards, [remove("Alpha")]), fees: busy, quoter });

    const small = withSimulatedComputeUnits(plan, [50_000]).transactions[0];
    const huge = withSimulatedComputeUnits(plan, [1_300_000]).transactions[0];

    // 1,000,000 µL × 60,000 units = 60,000 lamports: under the 100,000 cap, so the full market price.
    expect(priceOf(small.instructions)).toBe(1_000_000n);
    expect(small.feeLamports).toBe(65_000n);
    expect(limitOf(huge.instructions)).toBe(1_400_000);
    expect(huge.feeLamports).toBeLessThanOrEqual(105_000n);
  });

  it("leave a transaction as built when its simulation gave no figure", async () => {
    const { view, cards, quoter } = await wallet({ Alpha: sellable("Alpha") });
    const plan = await buildTransactions({ owner: OWNER, review: reviewOf(view, cards, [remove("Alpha")]), fees: quietFees, quoter });

    expect(withSimulatedComputeUnits(plan, [undefined])).toEqual(plan);
  });
});

/** Compiles a planned transaction the way the shells do (v0 message, one signer, its lookup tables) and measures it. */
function serializedSize(instructions: InstructionData[], lookupTables: Record<string, string[]> = {}): number {
  const message = new TransactionMessage({
    payerKey: new PublicKey(OWNER),
    recentBlockhash: key(2),
    instructions: instructions.map(
      (ix) =>
        new TransactionInstruction({
          programId: new PublicKey(ix.programId),
          keys: ix.accounts.map((a) => ({ ...a, pubkey: new PublicKey(a.pubkey) })),
          data: Buffer.from(ix.data, "base64"),
        }),
    ),
  }).compileToV0Message(
    Object.entries(lookupTables).map(
      ([table, addresses]) =>
        new AddressLookupTableAccount({
          key: new PublicKey(table),
          state: { deactivationSlot: 2n ** 64n - 1n, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses: addresses.map((a) => new PublicKey(a)) },
        }),
    ),
  );
  // web3.js only refuses messages over 1,232 bytes; the limit is on the whole signed transaction.
  return 1 + 64 + message.serialize().length;
}

/** The two compute-budget instructions in front, as every planned transaction has them. */
const withBudget = (ixs: InstructionData[]): InstructionData[] => [
  { programId: COMPUTE_BUDGET_PROGRAM, accounts: [], data: Buffer.from([2, 0, 0, 0, 0]).toString("base64") },
  { programId: COMPUTE_BUDGET_PROGRAM, accounts: [], data: Buffer.from([3, ...u64(0n)]).toString("base64") },
  ...ixs,
];

/** `count` holdings with real addresses, starting at key seed `from`. */
function manyHoldings(count: number, from: number, holding: (n: number) => Holding): Record<string, Holding> {
  return Object.fromEntries(
    Array.from({ length: count }, (_, i) => {
      const mint = key(from + 2 * i);
      return [mint, { ...holding(i), account: { address: key(from + 2 * i + 1), ...holding(i).account } }];
    }),
  );
}

describe("packing", () => {
  it("fits as many burn + close pairs into each transaction as the 1,232-byte limit allows", async () => {
    const holdings = manyHoldings(30, 10, () => ({}));
    const { view, cards } = await wallet(holdings);
    const review = reviewOf(
      view,
      cards,
      Object.values(holdings).map((h) => ({ type: "remove", account: h.account!.address! }) as QueueEvent),
    );

    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees, quoter: noQuotes });

    // 11 pairs fit with the two compute-budget instructions (measured with web3.js 1.99).
    expect(plan.transactions.map((tx) => work(tx.instructions).length / 2)).toEqual([11, 11, 8]);
    for (const tx of plan.transactions) expect(serializedSize(tx.instructions)).toBeLessThanOrEqual(1232);
  });

  it("fits up to 25 empty-account closes into one transaction", async () => {
    const { view, cards } = await wallet(manyHoldings(26, 10, () => ({ account: { amount: "0" } })));
    const review = reviewOf(view, cards, []);

    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees, quoter: noQuotes });

    expect(plan.transactions.map((tx) => work(tx.instructions).length)).toEqual([25, 1]);
    expect(plan.transactions.map((tx) => tx.label)).toEqual(["Close 25 empty accounts", "Close 1 empty account"]);
    for (const tx of plan.transactions) expect(serializedSize(tx.instructions)).toBeLessThanOrEqual(1232);
  });
});

describe("Token-2022 accounts holding withheld transfer fees", () => {
  // HarvestWithheldTokensToMint: TransferFeeExtension (26), sub-instruction 4; mint, then the source accounts.
  const harvest = (mint: string) => ({
    programId: TOKEN_2022_PROGRAM,
    data: [26, 4],
    keys: [
      { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: accountOf(mint), isSigner: false, isWritable: true },
    ],
  });
  const summary = (ix: InstructionData) => ({ programId: ix.programId, data: bytes(ix), keys: keys(ix) });
  const withheld = { program: "token-2022", extensions: { transferFee: { withheldAmount: "500" } } };

  it("first move the fees into the mint, then burn and close", async () => {
    const { view, cards } = await wallet({ Fee: { token: scamToken("Fee"), account: withheld } });
    const review = reviewOf(view, cards, [remove("Fee")]);

    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees, quoter: noQuotes });

    const [first, burn, close] = work(plan.transactions[0].instructions);
    expect(summary(first)).toEqual(harvest("Fee"));
    expect(bytes(burn)[0]).toBe(15);
    expect(bytes(close)).toEqual([9]);
  });

  it("first move the fees into the mint when only closing an empty account", async () => {
    const { view, cards } = await wallet({ Fee: { account: { ...withheld, amount: "0" } } });
    const review = reviewOf(view, cards, []);

    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees, quoter: noQuotes });

    const [first, close] = work(plan.transactions[0].instructions);
    expect(summary(first)).toEqual(harvest("Fee"));
    expect(bytes(close)).toEqual([9]);
  });

  it("skip the extra step when nothing is withheld", async () => {
    const { view, cards } = await wallet({
      Fee: { token: scamToken("Fee"), account: { ...withheld, extensions: { transferFee: { withheldAmount: "0" } } } },
    });
    const review = reviewOf(view, cards, [remove("Fee")]);

    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees, quoter: noQuotes });

    expect(work(plan.transactions[0].instructions).map((ix) => bytes(ix)[0])).toEqual([15, 9]);
  });
});

describe("holdings that are never included", () => {
  it("leaves out Frozen holdings and holdings whose token rules block removing them, even if a review lists them", async () => {
    const { view, cards } = await wallet({
      Scam: { token: scamToken("Scam") },
      Frozen: { token: scamToken("Frozen"), account: { frozen: true } },
      Paused: { token: scamToken("Paused"), account: { program: "token-2022", extensions: { burnBlockers: ["paused"] } } },
      Locked: {
        token: scamToken("Locked"),
        account: { program: "token-2022", extensions: { closeBlockers: ["closeAuthority"] } },
      },
    });
    const review = reviewOf(view, cards, [remove("Scam")]);
    // Force the Keep-only cards into the Burn & reclaim row, as a buggy screen might.
    const tampered = {
      ...review,
      burnAndReclaim: {
        ...review.burnAndReclaim,
        items: cards.map((card) => ({ account: card.account, card, backLamports: card.rentLamports })),
      },
    };

    const plan = await buildTransactions({ owner: OWNER, review: tampered, fees: quietFees, quoter: noQuotes });

    const touched = new Set(plan.transactions.flatMap((tx) => work(tx.instructions)).map((ix) => ix.accounts[0].pubkey));
    expect(touched).toEqual(new Set([accountOf("Scam")]));
    expect(plan.transactions.map((tx) => tx.label)).toEqual(["Burn & reclaim 1 token"]);
  });

  it("still closes a frozen account once it is empty", async () => {
    const { view, cards } = await wallet({ Frozen: { account: { frozen: true, amount: "0" } } });

    const plan = await buildTransactions({ owner: OWNER, review: reviewOf(view, cards, []), fees: quietFees, quoter: noQuotes });

    expect(plan.transactions.map((tx) => tx.label)).toEqual(["Close 1 empty account"]);
  });
});

describe("priority fees", () => {
  const budget = (ixs: InstructionData[]) => {
    const [limit, price] = ixs.filter((ix) => ix.programId === COMPUTE_BUDGET_PROGRAM).map(bytes);
    // SetComputeUnitLimit (2): u32 units; SetComputeUnitPrice (3): u64 micro-lamports per unit.
    expect([limit[0], price[0]]).toEqual([2, 3]);
    const le = (b: number[]) => b.reduceRight((n, byte) => n * 256n + BigInt(byte), 0n);
    return { units: le(limit.slice(1)), microLamports: le(price.slice(1)) };
  };

  it("offer the 75th percentile of recent fees paid by transactions writing the same accounts", async () => {
    const { view, cards } = await wallet({
      Scam: { token: scamToken("Scam") },
      Fee: { token: scamToken("Fee"), account: { program: "token-2022", extensions: { transferFee: { withheldAmount: "5" } } } },
      Empty: { account: { amount: "0" } },
    });
    const asked: string[][] = [];
    const fees: PriorityFees = {
      async getRecentPrioritizationFees(accounts) {
        asked.push(accounts);
        return [5000, 0, 300, 0, 100, 1000, 0, 200];
      },
    };

    const plan = await buildTransactions({
      owner: OWNER,
      review: reviewOf(view, cards, [remove("Scam"), remove("Fee")]),
      fees,
      quoter: noQuotes,
    });

    expect(plan.transactions).toHaveLength(1);
    // The accounts the transaction writes: token accounts and the mints burns write to.
    expect(new Set(asked[0])).toEqual(
      new Set([accountOf("Scam"), "Scam", accountOf("Fee"), "Fee", accountOf("Empty")]),
    );
    const { units, microLamports } = budget(plan.transactions[0].instructions);
    // Sorted: 0 0 0 100 200 300 1000 5000; the 75th percentile (nearest rank, 6th of 8) is 300.
    expect(microLamports).toBe(300n);
    // Solana's fee: 5,000 per signature + ceil(price × compute unit limit / 1,000,000).
    expect(plan.transactions[0].feeLamports).toBe(5_000n + (300n * units + 999_999n) / 1_000_000n);
  });

  it("never offer more than 0.0001 SOL per transaction", async () => {
    const { view, cards } = await wallet({ Scam: { token: scamToken("Scam") } });
    const busy: PriorityFees = { getRecentPrioritizationFees: async () => [50_000_000, 80_000_000] };

    const plan = await buildTransactions({ owner: OWNER, review: reviewOf(view, cards, [remove("Scam")]), fees: busy, quoter: noQuotes });

    const { units, microLamports } = budget(plan.transactions[0].instructions);
    expect((microLamports * units) / 1_000_000n).toBeLessThanOrEqual(100_000n);
    expect(plan.transactions[0].feeLamports).toBeLessThanOrEqual(105_000n);
    expect(plan.transactions[0].feeLamports).toBeGreaterThan(100_000n);
  });

  it("are just the base fee when nobody has paid one lately", async () => {
    const { view, cards } = await wallet({ Scam: { token: scamToken("Scam") } });

    const plan = await buildTransactions({ owner: OWNER, review: reviewOf(view, cards, [remove("Scam")]), fees: quietFees, quoter: noQuotes });

    expect(budget(plan.transactions[0].instructions).microLamports).toBe(0n);
    expect(plan.transactions[0].feeLamports).toBe(5_000n);
  });
});

describe("the safety rule: nothing of value goes anywhere but the owner's own address", () => {
  const STRANGER = key(200);
  const SYSTEM_PROGRAM = "11111111111111111111111111111111";
  const planOf = (...instructions: InstructionData[]) => ({
    transactions: [
      {
        kind: "burn-and-close" as const,
        label: "Test",
        holdings: [],
        instructions,
        addressLookupTables: {},
        recentPriorityFee: 0n,
        feeLamports: 5_000n,
      },
    ],
    leftOut: [],
  });
  const ix = (programId: string, data: number[], accounts: [string, boolean, boolean][]): InstructionData => ({
    programId,
    data: Buffer.from(data).toString("base64"),
    accounts: accounts.map(([pubkey, isSigner, isWritable]) => ({ pubkey, isSigner, isWritable })),
  });

  it("holds for every plan the engine builds", async () => {
    const { view, cards } = await wallet({
      Scam: { token: scamToken("Scam") },
      Fee: { token: scamToken("Fee"), account: { program: "token-2022", extensions: { transferFee: { withheldAmount: "5" } } } },
      Empty: { account: { amount: "0" } },
    });
    const plan = await buildTransactions({
      owner: OWNER,
      review: reviewOf(view, cards, [remove("Scam"), remove("Fee")]),
      fees: quietFees,
      quoter: noQuotes,
    });

    expect(() => assertSafePlan(OWNER, plan)).not.toThrow();
  });

  it("rejects a close that sends the rent to anyone else", () => {
    const close = ix(TOKEN_PROGRAM, [9], [[key(50), false, true], [STRANGER, false, true], [OWNER, true, false]]);

    expect(() => assertSafePlan(OWNER, planOf(close))).toThrow(/rent/i);
  });

  it("rejects sending tokens anywhere", () => {
    // TransferChecked (12) of 1,000 base units with 6 decimals, to someone else's account.
    const transfer = ix(
      TOKEN_2022_PROGRAM,
      [12, ...u64(1_000n), 6],
      [[key(50), false, true], [key(51), false, false], [key(52), false, true], [OWNER, true, false]],
    );

    expect(() => assertSafePlan(OWNER, planOf(transfer))).toThrow();
  });

  it("rejects sending SOL to anyone else, and allows it to the owner", () => {
    // System Transfer (2): u32 instruction index, u64 lamports; from, to.
    const toStranger = ix(SYSTEM_PROGRAM, [2, 0, 0, 0, ...u64(1_000_000n)], [[OWNER, true, true], [STRANGER, false, true]]);
    const toOwner = ix(SYSTEM_PROGRAM, [2, 0, 0, 0, ...u64(1_000_000n)], [[OWNER, true, true], [OWNER, false, true]]);

    expect(() => assertSafePlan(OWNER, planOf(toStranger))).toThrow(/SOL/);
    expect(() => assertSafePlan(OWNER, planOf(toOwner))).not.toThrow();
  });

  it("rejects handing control of an account to anyone (approve, set authority) and programs it doesn't know", () => {
    const approve = ix(TOKEN_PROGRAM, [4, ...u64(1n)], [[key(50), false, true], [STRANGER, false, false], [OWNER, true, false]]);
    const setAuthority = ix(TOKEN_PROGRAM, [6, 2, 1, ...new PublicKey(STRANGER).toBytes()], [[key(50), false, true], [OWNER, true, false]]);
    const unknown = ix(key(99), [1, 2, 3], [[OWNER, true, true]]);

    for (const bad of [approve, setAuthority, unknown]) expect(() => assertSafePlan(OWNER, planOf(bad))).toThrow();
  });
});

describe("the safety rule for Sells: a swap spends only the holding and pays out only to the owner's own account", () => {
  const STRANGER_WSOL = key(201);
  async function sellPlan(options: SwapOptions = {}) {
    const { view, cards } = await wallet({ Alpha: sellable("Alpha") });
    const { quoter } = recordingQuoter({ Alpha: sellQuote("Alpha", accountOf("Alpha"), 10_000_000n, options) });
    return buildTransactions({ owner: OWNER, review: reviewOf(view, cards, [remove("Alpha")]), fees: quietFees, quoter });
  }
  /** The engine-built sell with its swap instruction changed. */
  async function tamperedSwap(change: (swap: InstructionData) => InstructionData) {
    const plan = await sellPlan();
    const tx = plan.transactions[0];
    return {
      ...plan,
      transactions: [{ ...tx, instructions: tx.instructions.map((ix) => (ix.programId === JUPITER ? change(ix) : ix)) }],
    };
  }
  const withAccount = (ix: InstructionData, index: number, pubkey: string): InstructionData => ({
    ...ix,
    accounts: ix.accounts.map((a, i) => (i === index ? { ...a, pubkey } : a)),
  });

  it("holds for the Sells the engine builds", async () => {
    const plan = await sellPlan();

    expect(plan.transactions.map((tx) => tx.kind)).toEqual(["sell"]);
    expect(() => assertSafePlan(OWNER, plan)).not.toThrow();
  });

  it("leaves out a Sell whose quote would pay someone else, with a plain reason", async () => {
    const plan = await sellPlan({ destination: STRANGER_WSOL });

    expect(plan.transactions).toEqual([]);
    expect(plan.leftOut).toEqual([{ accounts: [accountOf("Alpha")], reason: expect.stringMatching(/safety check/) }]);
  });

  it("leaves out a holding kept outside the wallet's usual account for the token, which Jupiter sells from", async () => {
    const { view, cards } = await wallet({ Alpha: sellable("Alpha") });
    // Jupiter always spends from the wallet's associated account for the mint; this holding is another one.
    const { quoter } = recordingQuoter({ Alpha: sellQuote("Alpha", key(250), 10_000_000n) });

    const plan = await buildTransactions({ owner: OWNER, review: reviewOf(view, cards, [remove("Alpha")]), fees: quietFees, quoter });

    expect(plan.transactions).toEqual([]);
    expect(plan.leftOut).toEqual([{ accounts: [accountOf("Alpha")], reason: expect.stringMatching(/burn it instead/) }]);
  });

  it("leaves out a Sell whose quote takes a platform fee", async () => {
    const plan = await sellPlan({ platformFeeBps: 50 });

    expect(plan.transactions).toEqual([]);
    expect(plan.leftOut).toHaveLength(1);
  });

  it("rejects a swap that pays out to an account the owner doesn't own", async () => {
    // route_v2 account 2 is where the SOL goes.
    const plan = await tamperedSwap((swap) => withAccount(swap, 2, STRANGER_WSOL));

    expect(() => assertSafePlan(OWNER, plan)).toThrow(/someone else/);
  });

  it("rejects a swap with a second destination that isn't the owner's", async () => {
    // route_v2 account 7: an optional destination, absent as Jupiter's own address.
    const plan = await tamperedSwap((swap) => withAccount(swap, 7, STRANGER_WSOL));

    expect(() => assertSafePlan(OWNER, plan)).toThrow(/someone else/);
  });

  it("rejects a swap that spends from any account but the holding being sold", async () => {
    const plan = await tamperedSwap((swap) => withAccount(swap, 1, key(202)));

    expect(() => assertSafePlan(OWNER, plan)).toThrow(/other than the holding/);
  });

  it("rejects Jupiter instructions it doesn't know, such as exact-out swaps", async () => {
    // exact_out_route_v2: sha256("global:exact_out_route_v2")[0..8].
    const exactOut = [0x9d, 0x8a, 0xb8, 0x52, 0x15, 0xf4, 0xf3, 0x24];
    const plan = await tamperedSwap((swap) => ({
      ...swap,
      data: Buffer.from([...exactOut, ...bytes(swap).slice(8)]).toString("base64"),
    }));

    expect(() => assertSafePlan(OWNER, plan)).toThrow(/swap Dustwipe doesn't know/);
  });
});

describe("the demo wallet's recorded Jupiter quotes", () => {
  it("become Sells that pass the safety rule, each closing its account", async () => {
    const fixtures = await loadDemoFixtures();
    const { wallet: reader, market, quoter } = createFixtureAdapters(fixtures);
    const view = await buildCards({ owner: DEMO_OWNER, wallet: reader, market, now: recordedAt(fixtures) });
    const cards = await Promise.all(view.cards.map((card) => confirmCard({ owner: DEMO_OWNER, card, quoter, solUsd: view.solUsd })));
    const sellables = cards.filter((card) => card.category?.name === "sellable" || card.category?.name === "worth-keeping");
    const events = sellables.map((card): QueueEvent => ({ type: "change-how", account: card.account, action: "sell" }));
    const review = reviewQueue(events.reduce(applyQueueEvent, startQueue(view)), view, cards);
    expect(review.sell.items.length).toBeGreaterThan(0);

    const plan = await buildTransactions({ owner: DEMO_OWNER, review, fees: quietFees, quoter });

    expect(plan.leftOut).toEqual([]);
    const sells = plan.transactions.filter((tx) => tx.kind === "sell");
    expect(sells.map((tx) => tx.holdings)).toEqual(review.sell.items.map((item) => [item.account]));
    for (const tx of sells) {
      expect(work(tx.instructions).some((ix) => bytes(ix)[0] === 9 && ix.accounts[0].pubkey === tx.holdings[0])).toBe(true);
    }
  });
});

describe("retrying failed transactions", () => {
  it("rebuilds only the holdings of the transactions that failed", async () => {
    const holdings = manyHoldings(14, 10, () => ({}));
    const { view, cards } = await wallet({ ...holdings, Empty: { account: { amount: "0" } } });
    const review = reviewOf(
      view,
      cards,
      Object.values(holdings).map((h) => ({ type: "remove", account: h.account!.address! }) as QueueEvent),
    );
    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees, quoter: noQuotes });
    expect(plan.transactions.map((tx) => tx.holdings.length)).toEqual([11, 4]);
    const failed = plan.transactions[1];

    const retry = await buildTransactions({ owner: OWNER, review, fees: quietFees, quoter: noQuotes, only: failed.holdings });

    expect(retry.transactions.map((tx) => tx.holdings)).toEqual([failed.holdings]);
    expect(retry.transactions[0].label).toBe("Burn & reclaim 3 tokens, Close 1 empty account");
  });

  /** A Sell whose route leaves no room for its close, so the close is sent after the sale. */
  async function sellWithCloseAfter() {
    const pools = Array.from({ length: 20 }, (_, i) => key(100 + i));
    const { view, cards, quoter } = await wallet({ [key(20)]: sellable(key(20), { pools, padding: 25 }, { address: key(21) }) });
    const review = reviewOf(view, cards, [{ type: "remove", account: key(21) }]);
    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees, quoter });
    const [sell, closeAfter] = plan.transactions;
    expect(closeAfter.afterSale).toBe(true);
    return { review, quoter, sell, closeAfter };
  }

  it("only closes a sold account whose close after the sale failed: the sale already landed, so it is never sold again", async () => {
    const { review, sell, closeAfter } = await sellWithCloseAfter();
    const { quoter, asked } = recordingQuoter({});
    const results: SentTransaction[] = [
      { transaction: sell, status: "done" },
      { transaction: closeAfter, status: "failed" },
    ];

    const retry = await buildTransactions({ owner: OWNER, review, fees: quietFees, quoter, ...retryOf(results) });

    expect(asked).toEqual([]);
    expect(retry.leftOut).toEqual([]);
    expect(retry.transactions).toHaveLength(1);
    expect(retry.transactions[0]).toMatchObject({ kind: "burn-and-close", label: "Close 1 sold token's account", holdings: [key(21)] });
    // The sale has landed, so the close can be checked and sent straight away.
    expect(retry.transactions[0].afterSale).toBeFalsy();
    expect(work(retry.transactions[0].instructions).map(bytes)).toEqual([[9]]);
  });

  it("sells again, with its close after, when the sale itself failed", async () => {
    const { review, quoter, sell, closeAfter } = await sellWithCloseAfter();
    const results: SentTransaction[] = [
      { transaction: sell, status: "failed" },
      { transaction: closeAfter, status: "failed" },
    ];

    const retry = await buildTransactions({ owner: OWNER, review, fees: quietFees, quoter, ...retryOf(results) });

    expect(retry.transactions.map((tx) => ({ kind: tx.kind, afterSale: Boolean(tx.afterSale) }))).toEqual([
      { kind: "sell", afterSale: false },
      { kind: "burn-and-close", afterSale: true },
    ]);
  });
});

/** A chain whose simulation fails any transaction that touches `failing`, with `error`. */
function simulatingChain(failing: string | undefined, error: unknown) {
  const simulated: string[][] = [];
  const chain: Chain = {
    async simulate(_owner, transactions) {
      simulated.push(...transactions.map((tx) => tx.holdings));
      return transactions.map((tx) => {
        if (!failing || !tx.holdings.includes(failing)) return { error: null, unitsConsumed: 10_000 };
        const index = tx.instructions.findIndex((ix) => ix.accounts[0]?.pubkey === failing && bytes(ix)[0] === 15);
        return { error: typeof error === "function" ? error(index) : error };
      });
    },
    signAndSend: async (_owner, transactions) => transactions.map((_, i) => ({ status: "done", signature: `sig${i}` })),
    promptsFor: (count) => Math.min(count, 1),
    explorerUrl: (signature) => `https://explorer.example/${signature}`,
  };
  return { chain, simulated };
}

describe("checking the plan before the wallet is asked", () => {
  async function twoBurns() {
    const { view, cards } = await wallet({ Scam: { token: scamToken("Scam") }, Other: { token: scamToken("Other") } });
    return reviewOf(view, cards, [remove("Scam"), remove("Other")]);
  }

  it("leaves out only the holding a simulation points at, and rebuilds the rest", async () => {
    const review = await twoBurns();
    // Token error 0x11: the creator froze it since the wallet was read.
    const { chain } = simulatingChain(accountOf("Scam"), (index: number) => ({ InstructionError: [index, { Custom: 0x11 }] }));

    const prepared = await prepareTransactions({ owner: OWNER, review, fees: quietFees, quoter: noQuotes, chain });

    expect(prepared.dropped).toEqual([{ accounts: [accountOf("Scam")], reason: expect.stringMatching(/froze/) }]);
    expect(prepared.plan.transactions.map((tx) => tx.holdings)).toEqual([[accountOf("Other")]]);
    // The compute unit limit is what the simulation used (10,000) plus 20%.
    const [limit] = prepared.plan.transactions[0].instructions.filter((ix) => ix.programId === COMPUTE_BUDGET_PROGRAM).map(bytes);
    expect(limit).toEqual([2, ...u64(12_000n).slice(0, 4)]);
  });

  it("leaves out the whole transaction when its failure doesn't point at a holding", async () => {
    const review = await twoBurns();
    const { chain } = simulatingChain(accountOf("Scam"), "InsufficientFundsForFee");

    const prepared = await prepareTransactions({ owner: OWNER, review, fees: quietFees, quoter: noQuotes, chain });

    expect(prepared.dropped).toEqual([
      { accounts: [accountOf("Scam"), accountOf("Other")], reason: expect.stringMatching(/enough SOL/) },
    ]);
    expect(prepared.plan.transactions).toEqual([]);
  });

  it("doesn't simulate a close sent after its sale: until the sale lands, the account isn't empty", async () => {
    const pools = Array.from({ length: 20 }, (_, i) => key(100 + i));
    const { view, cards, quoter } = await wallet({ [key(20)]: sellable(key(20), { pools, padding: 25 }, { address: key(21) }) });
    const review = reviewOf(view, cards, [{ type: "remove", account: key(21) }]);
    const { chain, simulated } = simulatingChain(undefined, null);

    const prepared = await prepareTransactions({ owner: OWNER, review, fees: quietFees, quoter, chain });

    expect(prepared.plan.transactions.map((tx) => Boolean(tx.afterSale))).toEqual([false, true]);
    expect(simulated).toEqual([[key(21)]]);
  });
});

describe("closes sent after their sale", () => {
  /** Sells whose routes leave no room for their closes: the closes are sent after them, together. */
  async function sellsWithClosesAfter(...seeds: number[]) {
    const pools = Array.from({ length: 20 }, (_, i) => key(100 + i));
    const { view, cards, quoter } = await wallet(
      Object.fromEntries(seeds.map((seed) => [key(seed), sellable(key(seed), { pools, padding: 25 }, { address: key(seed + 1) })])),
    );
    const review = reviewOf(view, cards, seeds.map((seed): QueueEvent => ({ type: "remove", account: key(seed + 1) })));
    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees, quoter });
    return { review, quoter, plan };
  }

  /** A chain where the Sells of `unsold` fail, and closes are held back the way the Chain port promises. */
  function chainWhereSalesFail(unsold: string[]): Chain {
    return {
      simulate: async (_owner, transactions) => transactions.map(() => ({ error: null })),
      async signAndSend(_owner, transactions) {
        const outcomes = transactions.map((tx, i): SendOutcome =>
          tx.kind === "sell" && unsold.includes(tx.holdings[0])
            ? { status: "failed", signature: `sig${i}`, error: "BlockhashNotFound" }
            : { status: "done", signature: `sig${i}` },
        );
        const landed = outcomes.map((outcome) => outcome.status === "done");
        for (const i of closesAfterFailedSales(transactions, landed)) outcomes[i] = { status: "not-sent" };
        return outcomes;
      },
      promptsFor: () => 1,
      explorerUrl: () => undefined,
    };
  }

  it("are held back when their sale didn't land", async () => {
    const { plan } = await sellsWithClosesAfter(20);
    const [, closeAfter] = plan.transactions;
    expect(closeAfter.afterSale).toBe(true);

    expect(closesAfterFailedSales(plan.transactions, [false, true])).toEqual([1]);
    expect(closesAfterFailedSales(plan.transactions, [true, true])).toEqual([]);
  });

  it("leave no failed row of their own when their sale failed: retrying the sale closes the account too", async () => {
    const { plan } = await sellsWithClosesAfter(20);

    const results = await approveTransactions({ owner: OWNER, plan, chain: chainWhereSalesFail([key(21)]) });

    expect(results.map((r) => ({ transaction: r.transaction, status: r.status }))).toEqual([
      { transaction: plan.transactions[0], status: "failed" },
    ]);
  });

  it("that also close a sold account fail with a plain reason, and Retry failed only closes that one", async () => {
    const { review, quoter, plan } = await sellsWithClosesAfter(20, 30);
    const closeAfter = plan.transactions.filter((tx) => tx.afterSale);
    expect(closeAfter.map((tx) => tx.holdings)).toEqual([[key(21), key(31)]]);

    const results = await approveTransactions({ owner: OWNER, plan, chain: chainWhereSalesFail([key(21)]) });

    expect(results.find((r) => r.transaction.afterSale)).toMatchObject({
      status: "failed",
      reason: expect.stringMatching(/sale .* didn't go through/i),
    });
    const retry = await buildTransactions({ owner: OWNER, review, fees: quietFees, quoter, ...retryOf(results) });
    expect(retry.transactions.map((tx) => ({ kind: tx.kind, holdings: tx.holdings, afterSale: Boolean(tx.afterSale) }))).toEqual([
      { kind: "sell", holdings: [key(21)], afterSale: false },
      { kind: "burn-and-close", holdings: [key(31)], afterSale: false },
      { kind: "burn-and-close", holdings: [key(21)], afterSale: true },
    ]);
  });
});

describe("explaining a failed transaction", () => {
  async function twoBurns() {
    const { view, cards } = await wallet({
      Scam: { token: scamToken("Scam") },
      Fee: { token: scamToken("Fee"), account: { program: "token-2022", extensions: { transferFee: { withheldAmount: "5" } } } },
    });
    const plan = await buildTransactions({
      owner: OWNER,
      review: reviewOf(view, cards, [remove("Scam"), remove("Fee")]),
      fees: quietFees,
      quoter: noQuotes,
    });
    return plan.transactions[0];
  }
  const indexOf = (tx: Awaited<ReturnType<typeof twoBurns>>, mint: string, code: number) =>
    tx.instructions.findIndex((ix) => ix.accounts[0]?.pubkey === accountOf(mint) && bytes(ix)[0] === code);

  it("names the holding whose step failed, in plain language", async () => {
    const tx = await twoBurns();

    // Token-2022 error 0x23: the account still holds withheld transfer fees.
    const failure = explainFailure(tx, { InstructionError: [indexOf(tx, "Fee", 9), { Custom: 0x23 }] });

    expect(failure.account).toBe(accountOf("Fee"));
    expect(failure.reason).toMatch(/fee/i);
  });

  it("says the balance changed when the burn no longer matches it", async () => {
    const tx = await twoBurns();

    const failure = explainFailure(tx, { InstructionError: [indexOf(tx, "Scam", 15), { Custom: 1 }] });

    expect(failure).toEqual({ account: accountOf("Scam"), reason: expect.stringMatching(/balance changed/i) });
  });

  it("says when the wallet can't pay the network fee", async () => {
    const tx = await twoBurns();

    const failure = explainFailure(tx, "InsufficientFundsForFee");

    expect(failure.account).toBeUndefined();
    expect(failure.reason).toMatch(/enough SOL/);
  });

  async function oneSell() {
    const { view, cards, quoter } = await wallet({ Alpha: sellable("Alpha") });
    const plan = await buildTransactions({ owner: OWNER, review: reviewOf(view, cards, [remove("Alpha")]), fees: quietFees, quoter });
    const tx = plan.transactions[0];
    return { tx, swapAt: tx.instructions.findIndex((ix) => ix.programId === JUPITER) };
  }

  it("says the price moved when a sale fails on slippage", async () => {
    const { tx, swapAt } = await oneSell();

    // Jupiter's SlippageToleranceExceeded (6001).
    const failure = explainFailure(tx, { InstructionError: [swapAt, { Custom: 6001 }] });

    expect(failure.account).toBe(accountOf("Alpha"));
    expect(failure.reason).toMatch(/price moved/i);
    expect(failure.reason).not.toMatch(/slippage|instruction|program|custom|error/i);
  });

  it("says the sale was turned down for any other failure in the swap", async () => {
    const { tx, swapAt } = await oneSell();

    // An exchange's own error inside the route, e.g. 0x1 from a pool program.
    const failure = explainFailure(tx, { InstructionError: [swapAt, { Custom: 1 }] });

    expect(failure).toEqual({ account: accountOf("Alpha"), reason: expect.stringMatching(/sale/i) });
    expect(failure.reason).not.toMatch(/balance changed/i);
  });

  it("uses no jargon for errors it doesn't recognise", async () => {
    const tx = await twoBurns();

    const { reason } = explainFailure(tx, { SomethingNew: 7 });

    expect(reason).not.toMatch(/instruction|program|custom|error/i);
  });
});
