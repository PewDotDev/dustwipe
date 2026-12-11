import { describe, expect, it } from "vitest";
import { buildCards, cardsToConfirm, confirmCard } from "./index";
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
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString();

/** A healthy, actively traded token: none of the Scam or Dead rules apply. */
function healthyToken(mint: string, overrides: Partial<TokenMarket> = {}): TokenMarket {
  return {
    info: {
      mint,
      name: "Healthy Token",
      symbol: "HLTH",
      gtScore: 75,
      isHoneypot: "unknown",
      freezeAuthority: false,
      mintAuthority: false,
    },
    priceUsd: 0.5,
    lastTradeAt: daysAgo(1),
    pools: [{ address: `${mint}Pool`, name: "HLTH / SOL", liquidityUsd: 250_000 }],
    trades: [],
    ...overrides,
  };
}

/** 10 whole tokens (6 decimals) with the usual rent, unless overridden. */
function account(mint: string, overrides: Partial<AccountFixture> = {}): AccountFixture {
  return {
    address: `${mint}Account`,
    mint,
    amount: "10000000",
    decimals: 6,
    program: "token",
    rentLamports: "2039280",
    frozen: false,
    extensions: {},
    nft: { supply: "1000000000000" },
    ...overrides,
  };
}

/** A recorded-style `/build` quote selling the whole holding for `outLamports`. */
function quote(mint: string, outLamports: string, overrides: Partial<QuoteFixture> = {}): QuoteFixture {
  const instruction = { programId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", accounts: [], data: "" };
  return {
    inputMint: mint,
    inAmount: "10000000",
    outLamports,
    minOutLamports: outLamports,
    priceImpact: 0,
    computeBudgetInstructions: [],
    setupInstructions: [],
    swapInstruction: instruction,
    otherInstructions: [],
    addressLookupTables: {},
    ...overrides,
  };
}

interface Holding {
  token?: TokenMarket;
  account?: Partial<AccountFixture>;
  quote?: QuoteFixture;
}

/** Builds the cards for a wallet, then confirms each one with its Jupiter quote. */
async function confirmedCards(holdings: Record<string, Holding>) {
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
  return Promise.all(view.cards.map((card) => confirmCard({ owner: OWNER, card, quoter, solUsd: view.solUsd })));
}

async function confirmed(mint: string, holding: Holding) {
  const [card] = await confirmedCards({ [mint]: holding });
  return card;
}

describe("final categories from a Jupiter quote", () => {
  it("a holding that sells for more than burning returns is Sellable, with what you'd get", async () => {
    // 0.03 SOL at $150 = $4.50
    const card = await confirmed("SellMint", { token: healthyToken("SellMint"), quote: quote("SellMint", "30000000") });

    expect({ category: card.category, reason: card.reason }).toEqual({
      category: { name: "sellable", provisional: false },
      reason: "Someone will buy this from you for about US$4.50 right now.",
    });
  });

  it("a holding that would return less than selling costs is Dust, and both totals include its real rent", async () => {
    // Selling returns 50,000 lamports, but the sell transaction costs 5,000 + up to 100,000 lamports in fees.
    // This account holds 2,074,080 lamports of rent, not the usual 2,039,280.
    const card = await confirmed("DustMint", {
      token: healthyToken("DustMint"),
      account: { rentLamports: "2074080" },
      quote: quote("DustMint", "50000"),
    });

    expect(card.category).toEqual({ name: "dust", provisional: false });
    expect(card.sale).toMatchObject({
      sellTotalLamports: 50_000n - 105_000n + 2_074_080n,
      burnTotalLamports: 2_074_080n - 13_125n,
      recommended: "burn-and-reclaim",
    });
    expect(card.reason).toBe("Selling it would cost more in fees than it brings in. Burning it gets you more back.");
  });

  it("a holding that would really sell for more than $50 is Worth keeping", async () => {
    // 0.5 SOL at $150 = $75
    const card = await confirmed("RichMint", { token: healthyToken("RichMint"), quote: quote("RichMint", "500000000") });

    expect({ category: card.category, reason: card.reason, value: card.sale?.realSaleValueUsd }).toEqual({
      category: { name: "worth-keeping", provisional: false },
      reason: "It would sell for about US$75 right now. Worth keeping unless you want the SOL.",
      value: 75,
    });
  });

  it("Worth keeping goes by what a sale would really return, not price × balance", async () => {
    // 10 tokens at $12.50 look like $125, but selling them all only returns 0.02 SOL ($3)
    const card = await confirmed("ShallowMint", {
      token: healthyToken("ShallowMint", { priceUsd: 12.5 }),
      quote: quote("ShallowMint", "20000000"),
    });

    expect(card.category).toEqual({ name: "sellable", provisional: false });
    expect(card.sale?.realSaleValueUsd).toBe(3);
  });

  it("a big price impact that still beats burning stays Sellable; only the reason line mentions it", async () => {
    const card = await confirmed("ThinlyTradedMint", {
      token: healthyToken("ThinlyTradedMint"),
      quote: quote("ThinlyTradedMint", "10000000", { priceImpact: 0.08 }),
    });

    expect({ category: card.category, reason: card.reason, recommended: card.sale?.recommended }).toEqual({
      category: { name: "sellable", provisional: false },
      reason: "You'd get 8% less than the market price because few people trade it.",
      recommended: "sell",
    });
  });

  it("a big price impact never turns Dust into a sale, or a sale into Dust", async () => {
    const cards = await confirmedCards({
      ImpactDustMint: { token: healthyToken("ImpactDustMint"), quote: quote("ImpactDustMint", "50000", { priceImpact: 0.4 }) },
      SmallImpactMint: { token: healthyToken("SmallImpactMint"), quote: quote("SmallImpactMint", "10000000", { priceImpact: 0.01 }) },
    });

    expect(cards.map(({ category, reason }) => ({ name: category?.name, reason }))).toEqual([
      { name: "dust", reason: "Selling it would cost more in fees than it brings in. Burning it gets you more back." },
      { name: "sellable", reason: "Someone will buy this from you for about US$1.50 right now." },
    ]);
  });

  it("a fake $80 price backed by only $200 is Dead, even when a sale is quoted", async () => {
    // 10 tokens at $80 look like $800; the quote would make it look Worth keeping
    const card = await confirmed("FakePriceMint", {
      token: healthyToken("FakePriceMint", {
        priceUsd: 80,
        pools: [{ address: "FakePricePool", name: "FAKE / SOL", liquidityUsd: 200 }],
      }),
      quote: quote("FakePriceMint", "900000000"),
    });

    expect({ category: card.category, reason: card.reason, sale: card.sale }).toEqual({
      category: { name: "dead", provisional: false },
      reason: "Only US$200 is on offer for this token anywhere. That's too little for anyone to buy yours.",
      sale: undefined,
    });
  });

  it("a priced token nobody will buy right now is Dead", async () => {
    const card = await confirmed("NoRouteMint", { token: healthyToken("NoRouteMint") });

    expect({ category: card.category, reason: card.reason, recommended: card.sale?.recommended }).toEqual({
      category: { name: "dead", provisional: false },
      reason: "Nobody is buying this token right now, so it can't be sold.",
      recommended: "burn-and-reclaim",
    });
  });

  it("a token with no market data that Jupiter will buy at a profit is Sellable, priced by Jupiter", async () => {
    // 0.02 SOL at $150 = $3 for 10 tokens: $0.30 each
    const card = await confirmed("UnknownMint", { quote: quote("UnknownMint", "20000000") });

    expect({ category: card.category, reason: card.reason }).toEqual({
      category: { name: "sellable", provisional: false },
      reason: "Someone will buy this from you for about US$3 right now.",
    });
    expect(card.market).toMatchObject({ priceUsd: 0.3, priceSource: "jupiter" });
  });

  it("a token with no market data stays Dead when nobody will buy it, or only at a loss", async () => {
    const cards = await confirmedCards({
      UnknownNoRouteMint: {},
      UnknownLossMint: { quote: quote("UnknownLossMint", "1000") },
    });

    expect(cards.map(({ category, reason }) => ({ category, reason }))).toEqual([
      {
        category: { name: "dead", provisional: false },
        reason: "No exchange lists this token. Nobody can buy it from you.",
      },
      {
        category: { name: "dead", provisional: false },
        reason: "Selling it would cost more in fees than it brings in. Burning it gets you more back.",
      },
    ]);
  });

  it("a holding whose token rules forbid selling it can only be burned, whatever the quote", async () => {
    const cards = await confirmedCards({
      HookMint: {
        token: healthyToken("HookMint"),
        account: { program: "token-2022", extensions: { transferHook: true } },
        quote: quote("HookMint", "30000000"),
      },
      SoulboundMint: {
        account: { program: "token-2022", extensions: { nonTransferable: true } },
        quote: quote("SoulboundMint", "30000000"),
      },
    });

    expect(cards.map(({ category, reason, sale }) => ({ category, reason, sale }))).toEqual([
      {
        category: { name: "dead", provisional: false },
        reason: "This token's rules stop anyone from selling it, so it can only be burned.",
        sale: undefined,
      },
      {
        category: { name: "dead", provisional: false },
        reason: "This token's rules stop anyone from selling it, so it can only be burned.",
        sale: undefined,
      },
    ]);
  });
});

describe("which quotes to fetch next", () => {
  it("asks for quotes in card order, for the card on screen and a few cards ahead, skipping final ones", async () => {
    const { wallet, market } = createFixtureAdapters({
      wallet: {
        owner: OWNER,
        tokenAccounts: ["FirstMint", "SecondMint", "ThirdMint", "FourthMint", "FifthMint", "ScamMint"].map((mint) =>
          account(mint),
        ),
      },
      market: {
        solUsd: SOL_USD,
        tokens: {
          // Prices fall in card order; the Scam goes last, since nobody can buy it.
          FirstMint: healthyToken("FirstMint", { priceUsd: 0.6 }),
          SecondMint: healthyToken("SecondMint", { priceUsd: 0.5 }),
          ThirdMint: healthyToken("ThirdMint", { priceUsd: 0.4 }),
          FourthMint: healthyToken("FourthMint", { priceUsd: 0.3 }),
          FifthMint: healthyToken("FifthMint", { priceUsd: 0.2 }),
          ScamMint: { ...healthyToken("ScamMint"), info: { ...healthyToken("ScamMint").info!, isHoneypot: true } },
        },
      },
      quotes: { quotes: {} },
    });
    const { cards } = await buildCards({ owner: OWNER, wallet, market, now: NOW });

    expect(cardsToConfirm(cards, { onScreen: 0, ahead: 3 }).map((card) => card.mint)).toEqual([
      "FirstMint",
      "SecondMint",
      "ThirdMint",
      "FourthMint",
    ]);
    expect(cardsToConfirm(cards, { onScreen: 3, ahead: 3 }).map((card) => card.mint)).toEqual([
      "FourthMint",
      "FifthMint",
    ]);
  });
});

describe("final reason lines", () => {
  it("use plain words: no market jargon and no data source names", async () => {
    const cards = await confirmedCards({
      SellMint: { token: healthyToken("SellMint"), quote: quote("SellMint", "30000000") },
      ImpactMint: { token: healthyToken("ImpactMint"), quote: quote("ImpactMint", "30000000", { priceImpact: 0.3 }) },
      DustMint: { token: healthyToken("DustMint"), quote: quote("DustMint", "10") },
      RichMint: { token: healthyToken("RichMint"), quote: quote("RichMint", "900000000") },
      NoRouteMint: { token: healthyToken("NoRouteMint") },
      UnknownMint: { quote: quote("UnknownMint", "30000000") },
      HookMint: { token: healthyToken("HookMint"), account: { extensions: { transferHook: true } } },
    });

    expect(cards.every((card) => card.category && !card.category.provisional)).toBe(true);
    for (const { reason } of cards) {
      expect(reason).not.toMatch(
        /pool|liquidity|honeypot|gecko|coingecko|jupiter|slippage|price impact|swap|route|\bDEX\b|onchain|on-chain|lamport/i,
      );
    }
  });
});
