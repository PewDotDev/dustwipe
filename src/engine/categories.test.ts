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
