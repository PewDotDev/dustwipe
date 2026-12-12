import { describe, expect, it } from "vitest";
import { applyQueueEvent, buildCards, confirmCard, settleRemoves, startQueue } from "./index";
import { DEMO_OWNER, createDemoAdapters, createFixtureAdapters, loadDemoFixtures, recordedAt } from "../adapters/fixture";

/** The demo wallet's cards, before and after their recorded quotes, judged as of the recording. */
async function demoWallet() {
  const fixtures = await loadDemoFixtures();
  const { wallet, market, quoter } = createFixtureAdapters(fixtures);
  const view = await buildCards({ owner: DEMO_OWNER, wallet, market, now: recordedAt(fixtures) });
  const cards = await Promise.all(
    view.cards.map((card) => confirmCard({ owner: DEMO_OWNER, card, quoter, solUsd: view.solUsd })),
  );
  return { fixtures, view, cards };
}

describe("cleanup engine: the demo wallet", () => {
  it("is recorded with real market data and a real SOL price", async () => {
    const { fixtures, view } = await demoWallet();

    expect(fixtures.market.recordedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(view.solUsd).toBeGreaterThan(0);
    expect(JSON.stringify(fixtures)).not.toMatch(/api[_-]?key|x-cg-pro|x-api-key/i);
  });

  it("shows each holding as a card with its name, symbol and balance", async () => {
    const { view } = await demoWallet();

    for (const card of view.cards) {
      expect(card.name).not.toBe("");
      expect(card.symbol).not.toBe("");
      expect(Number(card.balance)).toBeGreaterThan(0);
    }
  });

  it("holds every Category once its quotes are in", async () => {
    const { cards } = await demoWallet();

    const judged = cards.filter((card) => !card.keepOnly);
    const categories = new Set(judged.map((card) => card.category?.name));
    expect([...categories].sort()).toEqual(["dead", "dust", "scam", "sellable", "worth-keeping"]);
    expect(judged.every((card) => card.category?.provisional === false)).toBe(true);
  });

  it("groups at least 3 Scam and zero-value Dead holdings into a Junk pile that comes first", async () => {
    const { view } = await demoWallet();

    const pile = view.junkPile!;
    expect(pile.accounts.length).toBeGreaterThanOrEqual(3);
    expect(pile.scam).toBeGreaterThan(0);
    expect(pile.dead).toBeGreaterThan(0);
    expect(view.cards.slice(0, pile.accounts.length).map((card) => card.account)).toEqual(pile.accounts);
  });

  it("says a token with a price but almost nothing on offer is Dead, whatever its price", async () => {
    const { cards } = await demoWallet();

    const fakePrice = cards.find(
      (card) => card.category?.name === "dead" && card.market.marketValueUsd > 50 && (card.market.topPool?.liquidityUsd ?? 0) < 500,
    );
    expect(fakePrice?.reason).toMatch(/too little for anyone to buy yours/);
  });

  it("recommends a sale with a big price impact, saying why it pays less than the market price", async () => {
    const { cards } = await demoWallet();

    const thin = cards.find((card) => card.category?.name === "sellable" && (card.sale?.quote?.priceImpact ?? 0) >= 0.05);
    expect(thin?.reason).toMatch(/less than the market price because few people trade it/);
    expect(thin?.sale?.recommended).toBe("sell");
  });

  it("has Empty accounts, Protected tokens, a Frozen holding and a blocked Token-2022 holding", async () => {
    const { view } = await demoWallet();

    expect(view.emptyAccounts.length).toBeGreaterThanOrEqual(2);
    expect(view.protectedTokens.length).toBeGreaterThanOrEqual(2);
    const frozen = view.cards.filter((card) => card.keepOnly?.reason === "frozen");
    expect(frozen).toHaveLength(1);
    expect(frozen[0].keepOnly?.message).toBe(
      "The token's creator froze this in your wallet. Nothing can remove it, but it can't harm you.",
    );
    const blocked = view.cards.filter((card) => card.keepOnly?.reason === "token-rules");
    expect(blocked.map((card) => card.program)).toEqual(["token-2022"]);
    expect(blocked[0].reason).toBe("This token's rules stop Dustwipe from removing it, so it stays in your wallet.");
  });

  it("has a Remove whose quote arrives late: unsettled at review until a retry gets the quote", async () => {
    const fixtures = await loadDemoFixtures();
    const [lateMint] = fixtures.quotes.late ?? [];
    const { wallet, market, quoter } = createDemoAdapters(fixtures, { quoteMs: 0, lateQuoteMs: 0, lateFailures: 2 });
    const view = await buildCards({ owner: DEMO_OWNER, wallet, market, now: recordedAt(fixtures) });
    const late = view.cards.find((card) => card.mint === lateMint)!;
    expect(late.category?.provisional).toBe(true);
    const state = applyQueueEvent(startQueue(view), { type: "remove", account: late.account });
    const settle = () => settleRemoves({ owner: DEMO_OWNER, state, cards: view.cards, quoter, solUsd: view.solUsd });

    expect((await settle()).failed).toEqual([late.account]);
    expect((await settle()).failed).toEqual([late.account]);
    const settled = await settle();

    expect(settled.failed).toEqual([]);
    expect(settled.cards.find((card) => card.account === late.account)?.category?.provisional).toBe(false);
  });
});
