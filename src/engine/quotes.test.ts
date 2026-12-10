import { describe, expect, it } from "vitest";
import { buildCards, confirmCard } from "./index";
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
    addressLookupTableAddresses: [],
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
      reason: "Someone will buy this from you for about $4.50 right now.",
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
});
