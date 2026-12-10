import { describe, expect, it } from "vitest";
import { buildCards, confirmCard } from "./index";
import { DEMO_OWNER, createDemoAdapters } from "../adapters/fixture";

describe("cleanup engine: wallet + market data -> cards", () => {
  it("shows each holding in the demo wallet as a card with its name, symbol and balance", async () => {
    const { wallet, market } = createDemoAdapters();

    const view = await buildCards({ owner: DEMO_OWNER, wallet, market });

    expect(
      view.cards.map(({ mint, name, symbol, balance }) => ({ mint, name, symbol, balance })),
    ).toEqual([
      {
        mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
        name: "Bonk",
        symbol: "Bonk",
        balance: "1250000.5",
      },
      {
        mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
        name: "dogwifhat",
        symbol: "$WIF",
        balance: "0.042",
      },
      {
        mint: "DuStWiPeScAmAirDrop1111111111111111111111111",
        name: "Free USDC Airdrop visit claim-usdc.example",
        symbol: "USDC",
        balance: "5000",
      },
    ]);
  });

  it("confirms the demo wallet's cards with recorded Jupiter quotes", async () => {
    const { wallet, market, quoter } = createDemoAdapters();
    const view = await buildCards({ owner: DEMO_OWNER, wallet, market });

    const cards = await Promise.all(
      view.cards.map((card) => confirmCard({ owner: DEMO_OWNER, card, quoter, solUsd: view.solUsd })),
    );

    expect(cards.map((card) => card.category)).toEqual([
      { name: "sellable", provisional: false },
      { name: "dust", provisional: false },
      { name: "scam", provisional: false },
    ]);
  });
});
