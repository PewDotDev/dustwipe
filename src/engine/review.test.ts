import { describe, expect, it } from "vitest";
import {
  applyQueueEvent,
  buildCards,
  confirmCard,
  reviewQueue,
  reviewTotals,
  settleRemoves,
  startQueue,
  type CleanupView,
  type QueueEvent,
  buildTransactions,
  type PriorityFees,
  type SwapQuoter,
} from "./index";
import {
  createFixtureAdapters,
  type MarketFixture,
  type QuotesFixture,
  type WalletFixture,
} from "../adapters/fixture";

type AccountFixture = WalletFixture["tokenAccounts"][number];
type TokenMarket = MarketFixture["tokens"][string];
type QuoteFixture = QuotesFixture["quotes"][string];

const OWNER = "TestWa11et111111111111111111111111111111111";
const NOW = new Date("2026-12-10T12:00:00Z");
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
/** Rent of a Token account, and a slightly bigger Token-2022 one: rent is each account's actual balance. */
const RENT = 2_039_280n;
const RENT_2022 = 2_074_080n;

function healthyToken(mint: string, overrides: Partial<TokenMarket> = {}): TokenMarket {
  return {
    info: {
      mint,
      name: `${mint} Token`,
      symbol: mint.slice(0, 4).toUpperCase(),
      gtScore: 75,
      isHoneypot: "unknown",
      freezeAuthority: false,
      mintAuthority: false,
    },
    priceUsd: 0.5,
    lastTradeAt: new Date(NOW.getTime() - 24 * 60 * 60 * 1000).toISOString(),
    pools: [{ address: `${mint}Pool`, name: "TOKEN / SOL", liquidityUsd: 250_000 }],
    trades: [],
    ...overrides,
  };
}

function scamToken(mint: string): TokenMarket {
  return healthyToken(mint, {
    info: { ...healthyToken(mint).info!, name: "Claim your airdrop", symbol: "CLAIM" },
  });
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

/** A Jupiter /build answer selling the whole holding for SOL into the owner's own wrapped-SOL account (route_v2). */
function quote(mint: string, outLamports: bigint): QuoteFixture {
  const meta = (pubkey: string, isSigner = false, isWritable = false) => ({ pubkey, isSigner, isWritable });
  const ownerWsol = `${OWNER}Wsol`;
  const routeV2 = [0xbb, 0x64, 0xfa, 0xcc, 0x31, 0xc4, 0xaf, 0x14];
  const amounts = [...u64le(10_000_000n), ...u64le(outLamports), 50, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  return {
    inputMint: mint,
    inAmount: "10000000",
    outLamports: outLamports.toString(),
    minOutLamports: outLamports.toString(),
    priceImpact: 0,
    computeBudgetInstructions: [],
    setupInstructions: [
      {
        programId: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
        accounts: [meta(OWNER, true, true), meta(ownerWsol, false, true), meta(OWNER), meta("So11111111111111111111111111111111111111112")],
        data: "AQ==",
      },
    ],
    swapInstruction: {
      programId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
      accounts: [meta(OWNER, true), meta(`${mint}Account`, false, true), meta(ownerWsol, false, true)],
      data: Buffer.from([...routeV2, ...amounts]).toString("base64"),
    },
    otherInstructions: [],
    addressLookupTables: {},
  };
}

function u64le(value: bigint): number[] {
  return Array.from({ length: 8 }, (_, i) => Number((value >> BigInt(8 * i)) & 0xffn));
}

interface Holding {
  token?: TokenMarket;
  account?: Partial<AccountFixture>;
  quote?: QuoteFixture;
}

/** A wallet's view (cards still Provisional), the same cards confirmed with their quotes, and the quoter. */
async function wallet(holdings: Record<string, Holding>, { solUsd = 150 } = {}) {
  const entries = Object.entries(holdings);
  const { wallet, market, quoter } = createFixtureAdapters({
    wallet: { owner: OWNER, tokenAccounts: entries.map(([mint, h]) => account(mint, h.account)) },
    market: {
      solUsd,
      tokens: Object.fromEntries(entries.filter(([, h]) => h.token).map(([mint, h]) => [mint, h.token!])),
    },
    quotes: { quotes: Object.fromEntries(entries.filter(([, h]) => h.quote).map(([mint, h]) => [mint, h.quote!])) },
  });
  const view = await buildCards({ owner: OWNER, wallet, market, now: NOW });
  const confirmed = await Promise.all(
    view.cards.map((card) => confirmCard({ owner: OWNER, card, quoter, solUsd: view.solUsd })),
  );
  return { view, confirmed, quoter };
}

const accountOf = (mint: string) => `${mint}Account`;
const remove = (mint: string): QueueEvent => ({ type: "remove", account: accountOf(mint) });
const keep = (mint: string): QueueEvent => ({ type: "keep", account: accountOf(mint) });

function play(view: CleanupView, events: QueueEvent[]) {
  return events.reduce(applyQueueEvent, startQueue(view));
}

const accounts = (items: { account: string }[]) => items.map((item) => item.account);

describe("the review screen's rows", () => {
  it("has Sell, Burn & reclaim, Close, Keep and Can't remove rows, each with what it gets back at the accounts' actual rent", async () => {
    const { view, confirmed } = await wallet({
      Alpha: { token: healthyToken("Alpha"), quote: quote("Alpha", 30_000_000n) },
      Beta: { token: healthyToken("Beta"), quote: quote("Beta", 20_000_000n) },
      Scam: { token: scamToken("Scam"), account: { program: "token-2022", rentLamports: RENT_2022.toString() } },
      Kept: { token: healthyToken("Kept"), quote: quote("Kept", 10_000_000n) },
      Frozen: { token: healthyToken("Frozen"), account: { frozen: true } },
      [USDC]: { account: { amount: "5000000" } },
      Empty1: { account: { amount: "0" } },
      Empty2: { account: { amount: "0", program: "token-2022", rentLamports: RENT_2022.toString() } },
    });
    const state = play(view, [remove("Alpha"), remove("Beta"), remove("Scam"), keep("Kept"), keep("Frozen")]);

    const review = reviewQueue(state, view, confirmed);

    expect(accounts(review.sell.items)).toEqual([accountOf("Alpha"), accountOf("Beta")]);
    // Before network fees: what the sale returns plus the account's rent.
    expect(review.sell.backLamports).toBe(30_000_000n + RENT + 20_000_000n + RENT);
    expect(accounts(review.burnAndReclaim.items)).toEqual([accountOf("Scam")]);
    expect(review.burnAndReclaim.backLamports).toBe(RENT_2022);
    expect(accounts(review.close.accounts)).toEqual([accountOf("Empty1"), accountOf("Empty2")]);
    expect(review.close.backLamports).toBe(RENT + RENT_2022);
    // Keep counts the kept card and the Protected token; the Frozen holding is under Can't remove.
    expect(review.keep.count).toBe(2);
    expect(accounts(review.keep.cards)).toEqual([accountOf("Kept")]);
    expect(review.cantRemove.count).toBe(1);
    expect(review.unsettled).toEqual([]);
  });
});

/** No recent priority fees: every Burn & reclaim and Close transaction costs just the base fee. */
const quietFees: PriorityFees = { getRecentPrioritizationFees: async () => [] };

describe("what the user gets back", () => {
  it("is every row's total less the plan's network fees, in SOL and US dollars, approved as N transactions", async () => {
    const { view, confirmed, quoter } = await wallet(
      {
        Alpha: { token: healthyToken("Alpha"), quote: quote("Alpha", 30_000_000n) },
        Scam: { token: scamToken("Scam") },
        Empty: { account: { amount: "0" } },
      },
      { solUsd: 200 },
    );
    const review = reviewQueue(play(view, [remove("Alpha"), remove("Scam")]), view, confirmed);
    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees, quoter });

    const totals = reviewTotals(review, plan, view.solUsd);

    // The sale is its own transaction, the burn and the close share one: 5,000 base fee each,
    // with no priority fee when nobody has paid one lately.
    // 30,000,000 sold + 3 × 2,039,280 rent − 10,000 fees = 36,107,840 lamports.
    expect(totals).toMatchObject({
      networkFeesLamports: 10_000n,
      youGetBackLamports: 36_107_840n,
      transactions: 2,
      canApprove: true,
    });
    expect(totals.youGetBackUsd).toBeCloseTo(7.221568, 6);
  });
});

describe("Removes swiped before their quote arrived", () => {
  it("are unsettled on review until settled, and can't be approved until then", async () => {
    const { view, quoter } = await wallet({
      Alpha: { token: healthyToken("Alpha"), quote: quote("Alpha", 30_000_000n) },
    });
    const review = reviewQueue(play(view, [remove("Alpha")]), view, view.cards);

    expect(accounts(review.unsettled)).toEqual([accountOf("Alpha")]);
    expect(review.sell.items).toEqual([]);
    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees, quoter });
    expect(reviewTotals(review, plan, view.solUsd).canApprove).toBe(false);
  });

  it("are settled to Sell or Burn & reclaim by their quote", async () => {
    const { view, quoter } = await wallet({
      Alpha: { token: healthyToken("Alpha"), quote: quote("Alpha", 30_000_000n) },
      Dust: { token: healthyToken("Dust", { priceUsd: 0.000001 }), quote: quote("Dust", 50_000n) },
      // GeckoTerminal knows nothing about it and Jupiter has no route: it can only be burned.
      Unknown: {},
    });
    const state = play(view, [remove("Alpha"), remove("Dust"), remove("Unknown")]);

    const { cards, failed } = await settleRemoves({ owner: OWNER, state, cards: view.cards, quoter, solUsd: view.solUsd });
    const review = reviewQueue(state, view, cards);

    expect(failed).toEqual([]);
    expect(review.unsettled).toEqual([]);
    expect(accounts(review.sell.items)).toEqual([accountOf("Alpha")]);
    expect(review.sell.backLamports).toBe(30_000_000n + RENT);
    expect(accounts(review.burnAndReclaim.items)).toEqual([accountOf("Dust"), accountOf("Unknown")]);
    expect(review.burnAndReclaim.backLamports).toBe(2n * RENT);
  });

  it("only quotes the Removes still waiting: kept and already-settled cards are left alone", async () => {
    const { view, confirmed, quoter } = await wallet({
      Alpha: { token: healthyToken("Alpha"), quote: quote("Alpha", 30_000_000n) },
      Beta: { token: healthyToken("Beta"), quote: quote("Beta", 20_000_000n) },
      Gamma: { token: healthyToken("Gamma"), quote: quote("Gamma", 10_000_000n) },
    });
    const quoted: string[] = [];
    const counting: SwapQuoter = {
      quoteSellAll: (request) => {
        quoted.push(request.mint);
        return quoter.quoteSellAll(request);
      },
    };
    const cards = [confirmed[0], view.cards[1], view.cards[2]];
    const state = play(view, [remove(cards[0].mint), keep(cards[1].mint), remove(cards[2].mint)]);

    await settleRemoves({ owner: OWNER, state, cards, quoter: counting, solUsd: view.solUsd });

    expect(quoted).toEqual([cards[2].mint]);
  });

  it("whose quote can't be fetched stay unsettled, and the review can't be approved", async () => {
    const { view } = await wallet({
      Alpha: { token: healthyToken("Alpha"), quote: quote("Alpha", 30_000_000n) },
    });
    const state = play(view, [remove("Alpha")]);
    const down: SwapQuoter = { quoteSellAll: () => Promise.reject(new Error("429 Too Many Requests")) };

    const { cards, failed } = await settleRemoves({ owner: OWNER, state, cards: view.cards, quoter: down, solUsd: view.solUsd });
    const review = reviewQueue(state, view, cards);

    expect(failed).toEqual([accountOf("Alpha")]);
    expect(accounts(review.unsettled)).toEqual([accountOf("Alpha")]);
    const plan = await buildTransactions({ owner: OWNER, review, fees: quietFees, quoter: down });
    expect(reviewTotals(review, plan, view.solUsd).canApprove).toBe(false);
  });
});

describe("changing queued items from the review screen", () => {
  const changeHow = (mint: string, action: "sell" | "burn-and-reclaim" | "keep"): QueueEvent => ({
    type: "change-how",
    account: accountOf(mint),
    action,
  });

  it("moves a holding between rows; taking it out of the queue moves it to Keep", async () => {
    const { view, confirmed } = await wallet({
      Alpha: { token: healthyToken("Alpha"), quote: quote("Alpha", 30_000_000n) },
      Beta: { token: healthyToken("Beta"), quote: quote("Beta", 20_000_000n) },
    });
    const swiped = [remove("Alpha"), remove("Beta")];

    const review = reviewQueue(
      play(view, [...swiped, changeHow("Alpha", "burn-and-reclaim"), changeHow("Beta", "keep")]),
      view,
      confirmed,
    );

    expect(review.sell.items).toEqual([]);
    expect(accounts(review.burnAndReclaim.items)).toEqual([accountOf("Alpha")]);
    expect(accounts(review.keep.cards)).toEqual([accountOf("Beta")]);
  });

  it("a burned Junk pile shows each of its holdings under Burn & reclaim", async () => {
    const { view, confirmed } = await wallet({
      Scam1: { token: scamToken("Scam1") },
      Scam2: { token: scamToken("Scam2") },
      Dead: { token: healthyToken("Dead", { pools: [] }) },
      Alpha: { token: healthyToken("Alpha"), quote: quote("Alpha", 30_000_000n) },
    });

    const review = reviewQueue(play(view, [{ type: "remove-junk-pile" }, keep("Alpha")]), view, confirmed);

    expect(accounts(review.burnAndReclaim.items).sort()).toEqual(
      [accountOf("Dead"), accountOf("Scam1"), accountOf("Scam2")].sort(),
    );
    expect(review.burnAndReclaim.backLamports).toBe(3n * RENT);
  });
});
