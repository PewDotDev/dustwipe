import { describe, expect, it } from "vitest";
import {
  applyQueueEvent,
  assertSafePlan,
  buildCards,
  buildTransactions,
  confirmCard,
  explainFailure,
  reviewQueue,
  startQueue,
  type CleanupView,
  type InstructionData,
  type PriorityFees,
  type QueueEvent,
} from "./index";
import { PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { createFixtureAdapters, type MarketFixture, type WalletFixture } from "../adapters/fixture";

type AccountFixture = WalletFixture["tokenAccounts"][number];
type TokenMarket = MarketFixture["tokens"][string];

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
}

async function wallet(holdings: Record<string, Holding>) {
  const entries = Object.entries(holdings);
  const { wallet, market, quoter } = createFixtureAdapters({
    wallet: { owner: OWNER, tokenAccounts: entries.map(([mint, h]) => account(mint, h.account)) },
    market: {
      solUsd: 150,
      tokens: Object.fromEntries(entries.filter(([, h]) => h.token).map(([mint, h]) => [mint, h.token!])),
    },
    quotes: { quotes: {} },
  });
  const view = await buildCards({ owner: OWNER, wallet, market, now: NOW });
  const cards = await Promise.all(
    view.cards.map((card) => confirmCard({ owner: OWNER, card, quoter, solUsd: view.solUsd })),
  );
  return { view, cards };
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

    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees });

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

    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees });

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
  it("close each empty account with its own program, rent going back to the owner", async () => {
    const { view, cards } = await wallet({
      Empty1: { account: { amount: "0" } },
      Empty2: { account: { amount: "0", program: "token-2022" } },
    });
    const review = reviewOf(view, cards, []);

    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees });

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

/** Compiles a planned transaction the way the shells do (v0 message, one signer) and measures it. */
function serializedSize(instructions: InstructionData[]): number {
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
  }).compileToV0Message();
  return new VersionedTransaction(message).serialize().length;
}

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

    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees });

    // 11 pairs fit with the two compute-budget instructions (measured with web3.js 1.99).
    expect(plan.transactions.map((tx) => work(tx.instructions).length / 2)).toEqual([11, 11, 8]);
    for (const tx of plan.transactions) expect(serializedSize(tx.instructions)).toBeLessThanOrEqual(1232);
  });

  it("fits up to 25 empty-account closes into one transaction", async () => {
    const { view, cards } = await wallet(manyHoldings(26, 10, () => ({ account: { amount: "0" } })));
    const review = reviewOf(view, cards, []);

    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees });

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

    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees });

    const [first, burn, close] = work(plan.transactions[0].instructions);
    expect(summary(first)).toEqual(harvest("Fee"));
    expect(bytes(burn)[0]).toBe(15);
    expect(bytes(close)).toEqual([9]);
  });

  it("first move the fees into the mint when only closing an empty account", async () => {
    const { view, cards } = await wallet({ Fee: { account: { ...withheld, amount: "0" } } });
    const review = reviewOf(view, cards, []);

    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees });

    const [first, close] = work(plan.transactions[0].instructions);
    expect(summary(first)).toEqual(harvest("Fee"));
    expect(bytes(close)).toEqual([9]);
  });

  it("skip the extra step when nothing is withheld", async () => {
    const { view, cards } = await wallet({
      Fee: { token: scamToken("Fee"), account: { ...withheld, extensions: { transferFee: { withheldAmount: "0" } } } },
    });
    const review = reviewOf(view, cards, [remove("Fee")]);

    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees });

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

    const plan = await buildTransactions({ owner: OWNER, review: tampered, fees: quietFees });

    const touched = new Set(plan.transactions.flatMap((tx) => work(tx.instructions)).map((ix) => ix.accounts[0].pubkey));
    expect(touched).toEqual(new Set([accountOf("Scam")]));
    expect(plan.transactions.map((tx) => tx.label)).toEqual(["Burn & reclaim 1 token"]);
  });

  it("still closes a frozen account once it is empty", async () => {
    const { view, cards } = await wallet({ Frozen: { account: { frozen: true, amount: "0" } } });

    const plan = await buildTransactions({ owner: OWNER, review: reviewOf(view, cards, []), fees: quietFees });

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

    const plan = await buildTransactions({ owner: OWNER, review: reviewOf(view, cards, [remove("Scam")]), fees: busy });

    const { units, microLamports } = budget(plan.transactions[0].instructions);
    expect((microLamports * units) / 1_000_000n).toBeLessThanOrEqual(100_000n);
    expect(plan.transactions[0].feeLamports).toBeLessThanOrEqual(105_000n);
    expect(plan.transactions[0].feeLamports).toBeGreaterThan(100_000n);
  });

  it("are just the base fee when nobody has paid one lately", async () => {
    const { view, cards } = await wallet({ Scam: { token: scamToken("Scam") } });

    const plan = await buildTransactions({ owner: OWNER, review: reviewOf(view, cards, [remove("Scam")]), fees: quietFees });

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
        ready: true,
        instructions,
        addressLookupTableAddresses: [],
        feeLamports: 5_000n,
      },
    ],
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

describe("retrying failed transactions", () => {
  it("rebuilds only the holdings of the transactions that failed", async () => {
    const holdings = manyHoldings(14, 10, () => ({}));
    const { view, cards } = await wallet({ ...holdings, Empty: { account: { amount: "0" } } });
    const review = reviewOf(
      view,
      cards,
      Object.values(holdings).map((h) => ({ type: "remove", account: h.account!.address! }) as QueueEvent),
    );
    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees });
    expect(plan.transactions.map((tx) => tx.holdings.length)).toEqual([11, 4]);
    const failed = plan.transactions[1];

    const retry = await buildTransactions({ owner: OWNER, review, fees: quietFees, only: failed.holdings });

    expect(retry.transactions.map((tx) => tx.holdings)).toEqual([failed.holdings]);
    expect(retry.transactions[0].label).toBe("Burn & reclaim 3 tokens, Close 1 empty account");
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

  it("uses no jargon for errors it doesn't recognise", async () => {
    const tx = await twoBurns();

    const { reason } = explainFailure(tx, { SomethingNew: 7 });

    expect(reason).not.toMatch(/instruction|program|custom|error/i);
  });
});
