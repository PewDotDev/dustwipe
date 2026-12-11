import { describe, expect, it } from "vitest";
import { buildCards, confirmCard, describeProblem, RateLimitedError, type MarketData, type SwapQuoter, type WalletReader } from "./index";
import { createFixtureAdapters, type WalletFixture } from "../adapters/fixture";

type AccountFixture = WalletFixture["tokenAccounts"][number];

const OWNER = "TestWa11et111111111111111111111111111111111";
const JUNK_MINT = "JunkMint11111111111111111111111111111111111";

function holding(overrides: Partial<AccountFixture> = {}): AccountFixture {
  return {
    address: "JunkAccount",
    mint: JUNK_MINT,
    amount: "1000000",
    decimals: 6,
    program: "token",
    rentLamports: "2039280",
    frozen: false,
    extensions: {},
    nft: { supply: "1000000000000" },
    ...overrides,
  };
}

function adapters(...tokenAccounts: AccountFixture[]) {
  return createFixtureAdapters({
    wallet: { owner: OWNER, tokenAccounts },
    market: { solUsd: 150, tokens: {} },
    quotes: { quotes: {} },
  });
}

describe("problems: plain-language messages with a retry", () => {
  it("says the wallet couldn't be read when the Solana network doesn't answer", async () => {
    const { market } = adapters();
    const wallet: WalletReader = { getTokenAccounts: () => Promise.reject(new Error("fetch failed")) };

    const error = await buildCards({ owner: OWNER, wallet, market }).catch((e: unknown) => e);

    const problem = describeProblem(error);
    expect(problem.title).toBe("Couldn't read your wallet");
    expect(problem.message).toMatch(/Solana network didn't answer/);
    expect(problem.message).toMatch(/Nothing in your wallet changed/);
    expect(problem.retry).toBe(true);
  });

  it("asks for a short wait when the Solana network is busy", async () => {
    const { market } = adapters();
    const wallet: WalletReader = {
      getTokenAccounts: () => Promise.reject(new Error('429 Too Many Requests: {"message":"Too many requests for a specific RPC call"}')),
    };

    const problem = describeProblem(await buildCards({ owner: OWNER, wallet, market }).catch((e: unknown) => e));

    expect(problem.title).toBe("Couldn't read your wallet");
    expect(problem.message).toMatch(/Solana network is busy/);
    expect(problem.retry).toBe(true);
  });

  it("says token prices aren't available when market data fails, not that the wallet couldn't be read", async () => {
    const { wallet, market } = adapters(holding());
    const down: MarketData = { ...market, getTokenPrices: () => Promise.reject(new Error("Market data is unavailable right now")) };

    const problem = describeProblem(await buildCards({ owner: OWNER, wallet, market: down }).catch((e: unknown) => e));

    expect(problem.title).toBe("Couldn't load token prices");
    expect(problem.message).toMatch(/Coingecko didn't answer/);
    expect(problem.retry).toBe(true);
  });

  it("asks for a minute's wait when market data is rate limited", async () => {
    const { wallet, market } = adapters(holding());
    const busy: MarketData = { ...market, getTokenInfo: () => Promise.reject(new RateLimitedError()) };

    const problem = describeProblem(await buildCards({ owner: OWNER, wallet, market: busy }).catch((e: unknown) => e));

    expect(problem.title).toBe("Couldn't load token prices");
    expect(problem.message).toMatch(/busy/);
    expect(problem.message).toMatch(/a minute/);
  });

  it("says the sale price couldn't be checked when Jupiter fails, and that the card can still be decided", async () => {
    const { wallet, market } = adapters(holding());
    const [card] = (await buildCards({ owner: OWNER, wallet, market })).cards;
    const down: SwapQuoter = { quoteSellAll: () => Promise.reject(new Error("Sale prices are unavailable right now")) };

    const problem = describeProblem(await confirmCard({ owner: OWNER, card, quoter: down, solUsd: 150 }).catch((e: unknown) => e));

    expect(problem.title).toBe("Couldn't check the sale price");
    expect(problem.message).toMatch(/Jupiter didn't answer/);
    expect(problem.message).toMatch(/You can still swipe it/);
    expect(problem.retry).toBe(true);
  });

  it("asks for a short wait when sale prices are rate limited", async () => {
    const { wallet, market } = adapters(holding());
    const [card] = (await buildCards({ owner: OWNER, wallet, market })).cards;
    const busy: SwapQuoter = { quoteSellAll: () => Promise.reject(new RateLimitedError()) };

    const problem = describeProblem(await confirmCard({ owner: OWNER, card, quoter: busy, solUsd: 150 }).catch((e: unknown) => e));

    expect(problem.message).toMatch(/Jupiter is busy/);
  });

  it.each([
    ["Phantom", Object.assign(new Error("User rejected the request."), { code: 4001 })],
    ["Solflare", new Error("Transaction cancelled")],
    ["Mobile Wallet Adapter", new Error("authorization request declined")],
    ["a wallet that names no reason", Object.assign(new Error(""), { code: 4001 })],
  ])("says you cancelled in your wallet when %s reports a rejection", (_wallet, error) => {
    const problem = describeProblem(error);

    expect(problem.title).toBe("You cancelled in your wallet");
    expect(problem.message).toMatch(/Nothing was sent/);
    expect(problem.retry).toBe(true);
  });
});
