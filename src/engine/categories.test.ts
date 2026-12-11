import { describe, expect, it } from "vitest";
import { buildCards } from "./index";
import { createFixtureAdapters, type MarketFixture, type WalletFixture } from "../adapters/fixture";

type AccountFixture = WalletFixture["tokenAccounts"][number];
type TokenMarket = MarketFixture["tokens"][string];

const OWNER = "TestWa11et111111111111111111111111111111111";
const NOW = new Date("2026-12-10T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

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

function withInfo(mint: string, info: Partial<NonNullable<TokenMarket["info"]>>, rest: Partial<TokenMarket> = {}) {
  const base = healthyToken(mint, rest);
  return { ...base, info: { ...base.info!, ...info } };
}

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

/** Builds cards for a wallet holding 10 of each given token (or the given accounts). */
async function cardsFor(tokens: Record<string, TokenMarket | undefined>, accounts?: AccountFixture[]) {
  const { wallet, market } = createFixtureAdapters({
    wallet: { owner: OWNER, tokenAccounts: accounts ?? Object.keys(tokens).map((mint) => account(mint)) },
    market: {
      solUsd: 150,
      tokens: Object.fromEntries(Object.entries(tokens).filter(([, value]) => value !== undefined)) as MarketFixture["tokens"],
    },
    quotes: { quotes: {} },
  });
  const view = await buildCards({ owner: OWNER, wallet, market, now: NOW });
  return view.cards;
}

async function verdict(mint: string, token: TokenMarket | undefined) {
  const [card] = await cardsFor({ [mint]: token });
  return { category: card.category, reason: card.reason };
}

describe("Scam rules", () => {
  it("a token flagged as a trap nobody can sell is Scam", async () => {
    expect(await verdict("TrapMint", withInfo("TrapMint", { isHoneypot: true }))).toEqual({
      category: { name: "scam", provisional: false },
      reason: "This token is built so nobody can ever sell it. It's a trap.",
    });
  });

  it('also treats a "yes" trap flag as Scam', async () => {
    expect((await verdict("TrapMint", withInfo("TrapMint", { isHoneypot: "yes" }))).category?.name).toBe("scam");
  });

  it("a token calling itself USDC that isn't the real USDC is Scam", async () => {
    expect(await verdict("FakeUsdcMint", withInfo("FakeUsdcMint", { name: "USD Coin", symbol: "USDC" }))).toEqual({
      category: { name: "scam", provisional: false },
      reason: "This pretends to be USDC, but it isn't the real one.",
    });
  });

  it("spots an imitation hidden in a longer name or a decorated symbol", async () => {
    const cards = await cardsFor({
      LongNameMint: withInfo("LongNameMint", { name: "Official Tether Bridge", symbol: "TBRG" }),
      DecoratedMint: withInfo("DecoratedMint", { name: "Staked sol", symbol: "$JitoSOL" }),
    });

    expect(cards.map(({ category, reason }) => ({ name: category?.name, reason }))).toEqual([
      { name: "scam", reason: "This pretends to be USDT, but it isn't the real one." },
      { name: "scam", reason: "This pretends to be JitoSOL, but it isn't the real one." },
    ]);
  });

  it("a token whose name carries a link is Scam", async () => {
    const cards = await cardsFor({
      LinkMint: withInfo("LinkMint", { name: "Visit rewards-portal.xyz", symbol: "RWD" }),
      UrlSymbolMint: withInfo("UrlSymbolMint", { name: "Gift", symbol: "https://t.me/gift" }),
    });

    expect(cards.map(({ category, reason }) => ({ name: category?.name, reason }))).toEqual([
      { name: "scam", reason: "Its name sends you to a website. That's a common trick to empty wallets." },
      { name: "scam", reason: "Its name sends you to a website. That's a common trick to empty wallets." },
    ]);
  });

  it("a token whose name or symbol says claim or airdrop is Scam", async () => {
    const cards = await cardsFor({
      ClaimMint: withInfo("ClaimMint", { name: "Claim your reward", symbol: "RWD" }),
      AirdropMint: withInfo("AirdropMint", { name: "Lucky", symbol: "AIRDROP" }),
    });

    expect(cards.map(({ category, reason }) => ({ name: category?.name, reason }))).toEqual([
      { name: "scam", reason: "It says you can claim a prize. That's a common trick to empty wallets." },
      { name: "scam", reason: "It says you can claim a prize. That's a common trick to empty wallets." },
    ]);
  });

  it("a token its creator can freeze that nobody can trade is Scam", async () => {
    expect(await verdict("FreezeNoPoolMint", withInfo("FreezeNoPoolMint", { freezeAuthority: true }, { pools: [] }))).toEqual({
      category: { name: "scam", provisional: false },
      reason: "Its creator can freeze it in your wallet, and nobody trades it. That's typical of scam airdrops.",
    });
  });

  it("a token its creator can freeze with a very poor trust score is Scam", async () => {
    expect(await verdict("FreezeLowScoreMint", withInfo("FreezeLowScoreMint", { freezeAuthority: true, gtScore: 19.9 }))).toEqual({
      category: { name: "scam", provisional: false },
      reason: "Its creator can freeze it in your wallet, and it shows many warning signs. That's typical of scam airdrops.",
    });
  });

  it("freezing power alone never makes a token Scam", async () => {
    const cards = await cardsFor({
      FreezeOnlyMint: withInfo("FreezeOnlyMint", { freezeAuthority: true, gtScore: 20 }),
      LowScoreOnlyMint: withInfo("LowScoreOnlyMint", { freezeAuthority: false, gtScore: 3 }),
    });

    expect(cards.map((card) => card.category?.name)).not.toContain("scam");
  });
});

describe("Dead rules", () => {
  it("a token no exchange lists is Dead", async () => {
    expect(await verdict("NoPoolMint", healthyToken("NoPoolMint", { pools: [], priceUsd: null }))).toEqual({
      category: { name: "dead", provisional: false },
      reason: "No exchange lists this token. Nobody can buy it from you.",
    });
  });

  it("a fake $80 price backed by only $200 is Dead", async () => {
    const token = healthyToken("ThinMint", {
      priceUsd: 8,
      pools: [{ address: "ThinPool", name: "THIN / SOL", liquidityUsd: 200 }],
    });

    expect(await verdict("ThinMint", token)).toEqual({
      category: { name: "dead", provisional: false },
      reason: "Only US$200 is on offer for this token anywhere. That's too little for anyone to buy yours.",
    });
  });

  it("judges by the token's most liquid pool, not the first one listed", async () => {
    const token = healthyToken("TwoPoolMint", {
      pools: [
        { address: "SmallPool", name: "TWO / USDC", liquidityUsd: 120 },
        { address: "BigPool", name: "TWO / SOL", liquidityUsd: 499.99 },
      ],
    });

    expect((await verdict("TwoPoolMint", token)).reason).toBe(
      "Only US$499.99 is on offer for this token anywhere. That's too little for anyone to buy yours.",
    );
  });

  it("says less than a dollar on offer is next to nothing, rather than $0", async () => {
    // A spam token from the demo wallet: a $3.73 price on $0.0008 on offer.
    const token = healthyToken("SpamMint", {
      priceUsd: 3.73,
      pools: [{ address: "SpamPool", name: "SPAM / SOL", liquidityUsd: 0.0008 }],
    });

    expect((await verdict("SpamMint", token)).reason).toBe(
      "Less than US$1 is on offer for this token anywhere. That's too little for anyone to buy yours.",
    );
  });

  it("a token nobody has traded for over 30 days is Dead", async () => {
    expect(await verdict("IdleMint", healthyToken("IdleMint", { lastTradeAt: daysAgo(45) }))).toEqual({
      category: { name: "dead", provisional: false },
      reason: "Nobody has traded this token in 45 days.",
    });
  });

  it("falls back to recent trades when no last trade time is known", async () => {
    const cards = await cardsFor({
      NoTradesMint: healthyToken("NoTradesMint", { lastTradeAt: undefined, trades: [] }),
      RecentTradeMint: healthyToken("RecentTradeMint", {
        lastTradeAt: undefined,
        trades: [{ at: daysAgo(3), volumeUsd: 40 }],
      }),
    });

    const byMint = (mint: string) => cards.find((card) => card.mint === mint);
    expect(byMint("NoTradesMint")).toMatchObject({
      category: { name: "dead" },
      reason: "Nobody has traded this token in over 30 days.",
    });
    expect(byMint("RecentTradeMint")?.category?.name).not.toBe("dead");
  });

  it("a token with no market data at all is provisionally Dead until a sale is tried", async () => {
    expect(await verdict("UnknownMint", undefined)).toEqual({
      category: { name: "dead", provisional: true },
      reason: "No exchange lists this token. Nobody can buy it from you.",
    });
  });
});

describe("Provisional categories for every other priced holding", () => {
  it("a holding worth a few dollars is provisionally Sellable while its sale price is checked", async () => {
    // 10 tokens at $0.50
    expect(await verdict("FiveDollarMint", healthyToken("FiveDollarMint", { priceUsd: 0.5 }))).toEqual({
      category: { name: "sellable", provisional: true },
      reason: "About US$5 at today's market price. Checking sale price…",
    });
  });

  it("a holding priced over $50 at today's market price is provisionally Worth keeping", async () => {
    expect(await verdict("RichMint", healthyToken("RichMint", { priceUsd: 12.5 }))).toEqual({
      category: { name: "worth-keeping", provisional: true },
      reason: "About US$125 at today's market price. Checking sale price…",
    });
  });

  it("a holding worth less than selling would cost in fees is provisionally Dust", async () => {
    // 10 tokens at $0.0001 = $0.001, far below a 0.000105 SOL (~$0.016) sell fee at $150/SOL
    expect(await verdict("CrumbMint", healthyToken("CrumbMint", { priceUsd: 0.0001 }))).toEqual({
      category: { name: "dust", provisional: true },
      reason: "Less than US$0.01 at today's market price. Checking sale price…",
    });
  });

  it("a token that only mentions SOL in its name isn't taken for an imitation", async () => {
    const cards = await cardsFor({
      SolDogMint: withInfo("SolDogMint", { name: "Sol Dog", symbol: "SOLDOG" }),
      SolanaCatMint: withInfo("SolanaCatMint", { name: "Solana Cat", symbol: "SCAT" }),
    });

    expect(cards.map((card) => card.category)).toEqual([
      { name: "sellable", provisional: true },
      { name: "sellable", provisional: true },
    ]);
  });
});

describe("Category order", () => {
  it("a Frozen scam token is Keep only, with the frozen explanation and no Category", async () => {
    const [card] = await cardsFor(
      { FrozenScamMint: withInfo("FrozenScamMint", { isHoneypot: true }) },
      [account("FrozenScamMint", { frozen: true })],
    );

    expect({ category: card.category, reason: card.reason, keepOnly: card.keepOnly?.reason }).toEqual({
      category: undefined,
      reason: "The token's creator froze this in your wallet. Nothing can remove it, but it can't harm you.",
      keepOnly: "frozen",
    });
  });

  it("Scam comes before Dead: a link-carrying token nobody trades is Scam", async () => {
    const token = withInfo("LinkNoPoolMint", { name: "Go to win-big.fun" }, { pools: [], priceUsd: null });

    expect((await verdict("LinkNoPoolMint", token)).category).toEqual({ name: "scam", provisional: false });
  });

  it("Dead comes before Worth keeping: a high price nobody can pay is Dead", async () => {
    // 10 tokens at $80 look like $800, but only $300 is on offer
    const token = healthyToken("FakePriceMint", {
      priceUsd: 80,
      pools: [{ address: "FakePricePool", name: "FAKE / SOL", liquidityUsd: 300 }],
    });

    expect((await verdict("FakePriceMint", token)).category).toEqual({ name: "dead", provisional: false });
  });
});

describe("Reason lines", () => {
  it("use plain words: no market jargon and no data source names", async () => {
    const cards = await cardsFor({
      TrapMint: withInfo("TrapMint", { isHoneypot: true }),
      FakeUsdcMint: withInfo("FakeUsdcMint", { symbol: "USDC" }),
      LinkMint: withInfo("LinkMint", { name: "claim at www.prize.example" }),
      FreezeNoPoolMint: withInfo("FreezeNoPoolMint", { freezeAuthority: true }, { pools: [] }),
      FreezeLowScoreMint: withInfo("FreezeLowScoreMint", { freezeAuthority: true, gtScore: 5 }),
      NoPoolMint: healthyToken("NoPoolMint", { pools: [] }),
      ThinMint: healthyToken("ThinMint", { pools: [{ address: "ThinPool", name: "THIN / SOL", liquidityUsd: 80 }] }),
      IdleMint: healthyToken("IdleMint", { lastTradeAt: daysAgo(90) }),
      UnknownMint: undefined,
      SellableMint: healthyToken("SellableMint"),
      RichMint: healthyToken("RichMint", { priceUsd: 100 }),
      CrumbMint: healthyToken("CrumbMint", { priceUsd: 0.00001 }),
    });

    expect(cards).toHaveLength(12);
    for (const { reason } of cards) {
      expect(reason).not.toMatch(
        /pool|liquidity|honeypot|gecko|coingecko|jupiter|gt[ _]?score|authority|rug|slippage|\bDEX\b|onchain|on-chain/i,
      );
    }
  });
});

describe("Market data on cards", () => {
  it("each card carries the market data its verdict was built from", async () => {
    const token = healthyToken("SeenMint", { priceUsd: 0.5, lastTradeAt: daysAgo(2) });
    const [card] = await cardsFor({ SeenMint: token });

    expect(card.market).toEqual({
      info: token.info,
      priceUsd: 0.5,
      priceSource: "coingecko",
      marketValueUsd: 5,
      topPool: { address: "SeenMintPool", name: "HLTH / SOL", liquidityUsd: 250_000 },
      lastTradeAt: daysAgo(2),
    });
  });
});
