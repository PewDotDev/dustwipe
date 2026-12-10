import { describe, expect, it } from "vitest";
import {
  applyQueueEvent,
  buildCards,
  confirmCard,
  removeOptions,
  startQueue,
  summariseQueue,
  type Card,
  type QueueEvent,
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
const SOL_USD = 150;
const RENT = 2_039_280n;
/** Rent − this holding's share of a batched burn transaction's fees. */
const BURN_TOTAL = RENT - 13_125n;
/** Quote out − the sell transaction's fees (5,000 base + 100,000 priority cap) + rent. */
const sellTotal = (outLamports: bigint) => outLamports - 105_000n + RENT;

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

function quote(mint: string, outLamports: bigint): QuoteFixture {
  const instruction = { programId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", accounts: [], data: "" };
  return {
    inputMint: mint,
    inAmount: "10000000",
    outLamports: outLamports.toString(),
    minOutLamports: outLamports.toString(),
    priceImpact: 0,
    computeBudgetInstructions: [],
    setupInstructions: [],
    swapInstruction: instruction,
    otherInstructions: [],
    addressLookupTables: {},
  };
}

interface Holding {
  token?: TokenMarket;
  account?: Partial<AccountFixture>;
  quote?: QuoteFixture;
}

/** Builds a wallet's cards (still Provisional) and a way to confirm them with their quotes. */
async function wallet(holdings: Record<string, Holding>) {
  const entries = Object.entries(holdings);
  const { wallet, market, quoter } = createFixtureAdapters({
    wallet: { owner: OWNER, tokenAccounts: entries.map(([mint, h]) => account(mint, h.account)) },
    market: {
      solUsd: SOL_USD,
      tokens: Object.fromEntries(entries.filter(([, h]) => h.token).map(([mint, h]) => [mint, h.token!])),
    },
    quotes: { quotes: Object.fromEntries(entries.filter(([, h]) => h.quote).map(([mint, h]) => [mint, h.quote!])) },
  });
  const view = await buildCards({ owner: OWNER, wallet, market, now: NOW });
  const confirmAll = (cards: Card[]) =>
    Promise.all(cards.map((card) => confirmCard({ owner: OWNER, card, quoter, solUsd: view.solUsd })));
  return { view, confirmed: await confirmAll(view.cards) };
}

const accountOf = (mint: string) => `${mint}Account`;
const remove = (mint: string): QueueEvent => ({ type: "remove", account: accountOf(mint) });
const keep = (mint: string): QueueEvent => ({ type: "keep", account: accountOf(mint) });
const undo: QueueEvent = { type: "undo" };

function play(view: Parameters<typeof startQueue>[0], events: QueueEvent[]) {
  return events.reduce(applyQueueEvent, startQueue(view));
}

describe("the Queue and running totals", () => {
  it("starts at 0 of N with nothing back yet", async () => {
    const { view, confirmed } = await wallet({
      Alpha: { token: healthyToken("Alpha"), quote: quote("Alpha", 30_000_000n) },
      Beta: { token: healthyToken("Beta"), quote: quote("Beta", 20_000_000n) },
    });

    expect(summariseQueue(startQueue(view), confirmed)).toMatchObject({
      decided: 0,
      total: 2,
      backSoFarLamports: 0n,
    });
  });

  it("removing a Sellable holding adds what selling returns, rent included; keeping adds nothing", async () => {
    const { view, confirmed } = await wallet({
      Alpha: { token: healthyToken("Alpha"), quote: quote("Alpha", 30_000_000n) },
      Beta: { token: healthyToken("Beta"), quote: quote("Beta", 20_000_000n) },
    });

    const state = play(view, [remove("Alpha"), keep("Beta")]);

    expect(summariseQueue(state, confirmed)).toMatchObject({
      decided: 2,
      total: 2,
      backSoFarLamports: sellTotal(30_000_000n),
    });
  });

  it("undo takes back every swipe in turn, newest first, down to the start", async () => {
    const { view, confirmed } = await wallet({
      Alpha: { token: healthyToken("Alpha"), quote: quote("Alpha", 30_000_000n) },
      Beta: { token: healthyToken("Beta"), quote: quote("Beta", 20_000_000n) },
      Gamma: { token: healthyToken("Gamma"), quote: quote("Gamma", 10_000_000n) },
    });
    const swiped = play(view, [remove("Alpha"), keep("Beta"), remove("Gamma")]);

    const totals = [1, 2, 3, 4].map((undos) =>
      summariseQueue(play(view, [remove("Alpha"), keep("Beta"), remove("Gamma"), ...Array(undos).fill(undo)]), confirmed),
    );

    expect(summariseQueue(swiped, confirmed).backSoFarLamports).toBe(sellTotal(30_000_000n) + sellTotal(10_000_000n));
    expect(totals.map(({ decided, backSoFarLamports }) => ({ decided, backSoFarLamports }))).toEqual([
      { decided: 2, backSoFarLamports: sellTotal(30_000_000n) },
      { decided: 1, backSoFarLamports: sellTotal(30_000_000n) },
      { decided: 0, backSoFarLamports: 0n },
      { decided: 0, backSoFarLamports: 0n },
    ]);
  });

  it("after an undo the same card is on screen again and can be swiped the other way", async () => {
    const { view, confirmed } = await wallet({
      Alpha: { token: healthyToken("Alpha"), quote: quote("Alpha", 30_000_000n) },
      Beta: { token: healthyToken("Beta"), quote: quote("Beta", 20_000_000n) },
    });

    const afterUndo = play(view, [remove("Alpha"), undo]);
    const swipedAgain = applyQueueEvent(afterUndo, keep("Alpha"));

    expect(summariseQueue(afterUndo, confirmed)).toMatchObject({ onScreen: accountOf("Alpha") });
    expect(summariseQueue(swipedAgain, confirmed)).toMatchObject({
      decided: 1,
      backSoFarLamports: 0n,
      onScreen: accountOf("Beta"),
    });
  });

  it("removing a Scam, Dead or Dust holding adds what burning gets back: its rent less the burn fee", async () => {
    const { view, confirmed } = await wallet({
      Scam: { token: scamToken("Scam") },
      Dead: { token: healthyToken("Dead", { pools: [] }) },
      Dust: { token: healthyToken("Dust", { priceUsd: 0.000001 }), quote: quote("Dust", 50_000n) },
    });

    const state = play(view, [remove("Scam"), remove("Dead"), remove("Dust")]);

    expect(confirmed.map((card) => [card.mint, card.category?.name])).toEqual(
      expect.arrayContaining([["Scam", "scam"], ["Dead", "dead"], ["Dust", "dust"]]),
    );
    expect(summariseQueue(state, confirmed).backSoFarLamports).toBe(3n * BURN_TOTAL);
  });

  it("a Remove swiped before the quote arrives is still queued, and is settled by the quote when it comes", async () => {
    const { view, confirmed } = await wallet({
      Alpha: { token: healthyToken("Alpha"), quote: quote("Alpha", 30_000_000n) },
      Beta: { token: healthyToken("Beta"), quote: quote("Beta", 20_000_000n) },
    });
    const state = play(view, [remove("Alpha")]);

    const beforeQuote = summariseQueue(state, view.cards);
    const afterQuote = summariseQueue(state, confirmed);

    expect(view.cards[0].category).toEqual({ name: "sellable", provisional: true });
    // Until the quote comes, Back so far counts only what burning would surely bring back.
    expect(beforeQuote).toMatchObject({
      decided: 1,
      backSoFarLamports: BURN_TOTAL,
      queue: [{ account: accountOf("Alpha"), action: "undecided" }],
    });
    expect(afterQuote).toMatchObject({
      decided: 1,
      backSoFarLamports: sellTotal(30_000_000n),
      queue: [{ account: accountOf("Alpha"), action: "sell" }],
    });
  });

  it("the queue lists each decision in swipe order, Keeps included", async () => {
    const { view, confirmed } = await wallet({
      Alpha: { token: healthyToken("Alpha"), quote: quote("Alpha", 30_000_000n) },
      Scam: { token: scamToken("Scam") },
      Beta: { token: healthyToken("Beta"), quote: quote("Beta", 20_000_000n) },
    });

    const state = play(view, [keep("Alpha"), remove("Scam"), remove("Beta"), undo, keep("Beta")]);

    expect(summariseQueue(state, confirmed).queue.map(({ account, action }) => ({ account, action }))).toEqual([
      { account: accountOf("Alpha"), action: "keep" },
      { account: accountOf("Scam"), action: "burn-and-reclaim" },
      { account: accountOf("Beta"), action: "keep" },
    ]);
  });

  it("a Frozen holding can only be kept: a Remove on it is ignored", async () => {
    const { view, confirmed } = await wallet({
      Frozen: { token: healthyToken("Frozen"), account: { frozen: true } },
      Alpha: { token: healthyToken("Alpha"), quote: quote("Alpha", 30_000_000n) },
    });

    const state = play(view, [remove("Frozen")]);

    expect(summariseQueue(state, confirmed)).toMatchObject({ decided: 0, queue: [] });
  });

  it("a card can be decided only once until it is undone", async () => {
    const { view, confirmed } = await wallet({
      Alpha: { token: healthyToken("Alpha"), quote: quote("Alpha", 30_000_000n) },
      Beta: { token: healthyToken("Beta"), quote: quote("Beta", 20_000_000n) },
    });

    const state = play(view, [remove("Alpha"), remove("Alpha"), keep("Alpha")]);

    expect(summariseQueue(state, confirmed)).toMatchObject({
      decided: 1,
      backSoFarLamports: sellTotal(30_000_000n),
    });
  });
});

describe("card order", () => {
  it("cards come highest sale value first; tokens nobody can buy go last, whatever their price says", async () => {
    const { view } = await wallet({
      Small: { token: healthyToken("Small", { priceUsd: 0.2 }) },
      FakePrice: { token: healthyToken("FakePrice", { priceUsd: 8, pools: [{ address: "P", name: "X", liquidityUsd: 200 }] }) },
      Big: { token: healthyToken("Big", { priceUsd: 3 }) },
      Scam: { token: scamToken("Scam") },
      Middle: { token: healthyToken("Middle", { priceUsd: 1 }) },
    });

    expect(view.cards.map((card) => card.mint)).toEqual(["Big", "Middle", "Small", "FakePrice", "Scam"]);
  });

});

const deadToken = (mint: string) => healthyToken(mint, { pools: [] });

describe("the Junk pile", () => {
  it("groups every Scam and zero-value Dead holding into one card that comes first", async () => {
    const { view } = await wallet({
      Alpha: { token: healthyToken("Alpha"), quote: quote("Alpha", 30_000_000n) },
      Scam: { token: scamToken("Scam") },
      DeadOne: { token: deadToken("DeadOne") },
      DeadTwo: { token: deadToken("DeadTwo") },
    });

    expect(view.junkPile).toEqual({
      accounts: [accountOf("Scam"), accountOf("DeadOne"), accountOf("DeadTwo")],
      dead: 2,
      scam: 1,
      burnTotalLamports: 3n * BURN_TOTAL,
    });
    expect(view.cards.map((card) => card.mint)).toEqual(["Scam", "DeadOne", "DeadTwo", "Alpha"]);
  });

  it("with fewer than 3 junk holdings there is no pile: they are ordinary cards, last", async () => {
    const { view } = await wallet({
      Scam: { token: scamToken("Scam") },
      Alpha: { token: healthyToken("Alpha"), quote: quote("Alpha", 30_000_000n) },
      DeadOne: { token: deadToken("DeadOne") },
    });

    expect(view.junkPile).toBeUndefined();
    expect(view.cards.map((card) => card.mint)).toEqual(["Alpha", "Scam", "DeadOne"]);
  });

  it("a token with no market data stays out of the pile: Jupiter may still buy it", async () => {
    const { view } = await wallet({
      Scam: { token: scamToken("Scam") },
      DeadOne: { token: deadToken("DeadOne") },
      Unknown: {},
    });

    expect(view.cards.find((card) => card.mint === "Unknown")?.category).toEqual({ name: "dead", provisional: true });
    expect(view.junkPile).toBeUndefined();
  });
});

describe("swiping the Junk pile", () => {
  async function junkWallet() {
    return wallet({
      Alpha: { token: healthyToken("Alpha"), quote: quote("Alpha", 30_000_000n) },
      Scam: { token: scamToken("Scam") },
      DeadOne: { token: deadToken("DeadOne") },
      DeadTwo: { token: deadToken("DeadTwo") },
    });
  }
  const removePile: QueueEvent = { type: "remove-junk-pile" };
  const splitPile: QueueEvent = { type: "split-junk-pile" };

  it("the pile is on screen first, in front of the first individual card", async () => {
    const { view, confirmed } = await junkWallet();

    expect(summariseQueue(startQueue(view), confirmed)).toMatchObject({
      junkPileOnScreen: true,
      onScreen: accountOf("Alpha"),
      decided: 0,
      total: 4,
    });
  });

  it("left queues Burn & reclaim for every holding in it, in one swipe that one undo takes back", async () => {
    const { view, confirmed } = await junkWallet();

    const removed = summariseQueue(play(view, [removePile]), confirmed);
    const undone = summariseQueue(play(view, [removePile, undo]), confirmed);

    expect(removed).toMatchObject({ junkPileOnScreen: false, onScreen: accountOf("Alpha"), decided: 3 });
    expect(removed.backSoFarLamports).toBe(3n * BURN_TOTAL);
    expect(removed.queue.map(({ account, action }) => ({ account, action }))).toEqual([
      { account: accountOf("Scam"), action: "burn-and-reclaim" },
      { account: accountOf("DeadOne"), action: "burn-and-reclaim" },
      { account: accountOf("DeadTwo"), action: "burn-and-reclaim" },
    ]);
    expect(undone).toMatchObject({ junkPileOnScreen: true, decided: 0, backSoFarLamports: 0n });
  });

  it("right splits it into individual cards at the front of the stack; undo puts the pile back", async () => {
    const { view, confirmed } = await junkWallet();

    const split = play(view, [splitPile]);
    const afterOneSwipe = applyQueueEvent(split, keep("Scam"));

    expect(summariseQueue(split, confirmed)).toMatchObject({
      junkPileOnScreen: false,
      onScreen: accountOf("Scam"),
      decided: 0,
    });
    expect(summariseQueue(afterOneSwipe, confirmed)).toMatchObject({ onScreen: accountOf("DeadOne"), decided: 1 });
    expect(summariseQueue(play(view, [splitPile, undo]), confirmed)).toMatchObject({ junkPileOnScreen: true });
  });

  it("while the pile is waiting, its holdings can't be swiped one by one", async () => {
    const { view, confirmed } = await junkWallet();

    const state = play(view, [remove("Scam"), keep("DeadOne")]);

    expect(summariseQueue(state, confirmed)).toMatchObject({ junkPileOnScreen: true, decided: 0, queue: [] });
  });
});

describe("changing how a holding is removed", () => {
  const changeHow = (mint: string, action: "sell" | "burn-and-reclaim" | "keep"): QueueEvent => ({
    type: "change-how",
    account: accountOf(mint),
    action,
  });

  it("choosing Burn & reclaim for a Sellable holding queues the burn, and that card is done", async () => {
    const { view, confirmed } = await wallet({
      Alpha: { token: healthyToken("Alpha"), quote: quote("Alpha", 30_000_000n) },
      Beta: { token: healthyToken("Beta"), quote: quote("Beta", 20_000_000n) },
    });

    const summary = summariseQueue(play(view, [changeHow("Alpha", "burn-and-reclaim")]), confirmed);

    expect(summary).toMatchObject({
      decided: 1,
      backSoFarLamports: BURN_TOTAL,
      onScreen: accountOf("Beta"),
      queue: [{ account: accountOf("Alpha"), action: "burn-and-reclaim" }],
    });
  });

  it("choosing Sell for a Dust holding queues the sale at what the quote returns", async () => {
    const { view, confirmed } = await wallet({
      Dust: { token: healthyToken("Dust", { priceUsd: 0.000001 }), quote: quote("Dust", 50_000n) },
    });

    const summary = summariseQueue(play(view, [changeHow("Dust", "sell")]), confirmed);

    expect(confirmed[0].category?.name).toBe("dust");
    expect(summary).toMatchObject({
      backSoFarLamports: sellTotal(50_000n),
      queue: [{ account: accountOf("Dust"), action: "sell" }],
    });
  });

  it("changing a queued holding replaces its decision in place; undo brings the old one back", async () => {
    const { view, confirmed } = await wallet({
      Alpha: { token: healthyToken("Alpha"), quote: quote("Alpha", 30_000_000n) },
      Beta: { token: healthyToken("Beta"), quote: quote("Beta", 20_000_000n) },
    });
    const swiped = [remove("Alpha"), keep("Beta")];

    const changed = summariseQueue(play(view, [...swiped, changeHow("Alpha", "keep")]), confirmed);
    const undone = summariseQueue(play(view, [...swiped, changeHow("Alpha", "keep"), undo]), confirmed);

    expect(changed).toMatchObject({ decided: 2, backSoFarLamports: 0n });
    expect(changed.queue.map(({ account, action }) => ({ account, action }))).toEqual([
      { account: accountOf("Alpha"), action: "keep" },
      { account: accountOf("Beta"), action: "keep" },
    ]);
    expect(undone).toMatchObject({ decided: 2, backSoFarLamports: sellTotal(30_000_000n) });
  });

  it("a Keep-only holding can only be changed to Keep", async () => {
    const { view, confirmed } = await wallet({
      Frozen: { token: healthyToken("Frozen"), account: { frozen: true }, quote: quote("Frozen", 30_000_000n) },
    });

    const state = play(view, [changeHow("Frozen", "sell"), changeHow("Frozen", "burn-and-reclaim")]);

    expect(summariseQueue(state, confirmed)).toMatchObject({ decided: 0, queue: [] });
    expect(summariseQueue(applyQueueEvent(state, changeHow("Frozen", "keep")), confirmed).queue).toMatchObject([
      { action: "keep" },
    ]);
  });

  it("Sell can never be queued for a Scam holding, alone or after the Junk pile is burned", async () => {
    const scamWithQuote = { token: scamToken("Scam"), quote: quote("Scam", 900_000_000n) };
    const alone = await wallet({ Scam: scamWithQuote });
    const inPile = await wallet({
      Scam: scamWithQuote,
      DeadOne: { token: deadToken("DeadOne") },
      DeadTwo: { token: deadToken("DeadTwo") },
    });

    const aloneState = play(alone.view, [changeHow("Scam", "sell")]);
    const removedThenSold = play(alone.view, [remove("Scam"), changeHow("Scam", "sell")]);
    const pileThenSold = play(inPile.view, [{ type: "remove-junk-pile" }, changeHow("Scam", "sell")]);

    expect(summariseQueue(aloneState, alone.confirmed).queue).toEqual([]);
    expect(summariseQueue(removedThenSold, alone.confirmed).queue).toMatchObject([{ action: "burn-and-reclaim" }]);
    expect(summariseQueue(pileThenSold, inPile.confirmed).queue).toMatchObject([
      { account: accountOf("Scam"), action: "burn-and-reclaim" },
      { action: "burn-and-reclaim" },
      { action: "burn-and-reclaim" },
    ]);
  });

  it("a holding whose token rules block transfers can't be changed to Sell", async () => {
    const { view, confirmed } = await wallet({
      Hooked: {
        token: healthyToken("Hooked"),
        account: { program: "token-2022", extensions: { transferHook: true } },
        quote: quote("Hooked", 30_000_000n),
      },
    });

    const state = play(view, [changeHow("Hooked", "sell")]);

    expect(summariseQueue(state, confirmed).queue).toEqual([]);
  });
});

describe("the change-how choices on a card", () => {
  it("offers Sell and Burn & reclaim with their full totals, rent included, the better one recommended", async () => {
    const { confirmed } = await wallet({
      Alpha: { token: healthyToken("Alpha"), quote: quote("Alpha", 30_000_000n) },
      Dust: { token: healthyToken("Dust", { priceUsd: 0.000001 }), quote: quote("Dust", 50_000n) },
    });
    const card = (mint: string) => confirmed.find((c) => c.mint === mint)!;

    expect(removeOptions(card("Alpha"))).toEqual([
      { action: "sell", backLamports: sellTotal(30_000_000n), recommended: true },
      { action: "burn-and-reclaim", backLamports: BURN_TOTAL, recommended: false },
    ]);
    expect(removeOptions(card("Dust"))).toEqual([
      { action: "sell", backLamports: sellTotal(50_000n), recommended: false },
      { action: "burn-and-reclaim", backLamports: BURN_TOTAL, recommended: true },
    ]);
  });

  it("never offers Sell for a Scam holding, or when nobody would buy it", async () => {
    const { confirmed } = await wallet({
      Scam: { token: scamToken("Scam"), quote: quote("Scam", 900_000_000n) },
      NoRoute: { token: healthyToken("NoRoute") },
    });

    for (const card of confirmed) {
      expect(removeOptions(card)).toEqual([{ action: "burn-and-reclaim", backLamports: BURN_TOTAL, recommended: true }]);
    }
  });

  it("before the quote arrives, Sell has no total yet and nothing is recommended", async () => {
    const { view } = await wallet({ Alpha: { token: healthyToken("Alpha"), quote: quote("Alpha", 30_000_000n) } });

    expect(removeOptions(view.cards[0])).toEqual([
      { action: "sell", pending: true, recommended: false },
      { action: "burn-and-reclaim", backLamports: BURN_TOTAL, recommended: false },
    ]);
  });

  it("a Keep-only holding offers no way to remove it", async () => {
    const { confirmed } = await wallet({ Frozen: { token: healthyToken("Frozen"), account: { frozen: true } } });

    expect(removeOptions(confirmed[0])).toEqual([]);
  });
});
