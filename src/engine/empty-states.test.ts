import { describe, expect, it } from "vitest";
import { buildCards, emptyState } from "./index";
import { createFixtureAdapters, type WalletFixture } from "../adapters/fixture";

type AccountFixture = WalletFixture["tokenAccounts"][number];

const OWNER = "TestWa11et111111111111111111111111111111111";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

function account(overrides: Partial<AccountFixture>): AccountFixture {
  return {
    address: "SomeAccount",
    mint: "JunkMint11111111111111111111111111111111111",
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

async function readWallet(...tokenAccounts: AccountFixture[]) {
  const { wallet, market } = createFixtureAdapters({
    wallet: { owner: OWNER, tokenAccounts },
    market: { solUsd: 150, tokens: {} },
    quotes: { quotes: {} },
  });
  return buildCards({ owner: OWNER, wallet, market });
}

describe("empty states: when there is nothing to swipe", () => {
  it("says there is nothing to clean for a wallet with no token accounts", async () => {
    const state = emptyState(await readWallet());

    expect(state?.title).toBe("Nothing to clean");
    expect(state?.message).toMatch(/no tokens to remove/);
  });

  it("says there is nothing to clean when the only token account is an NFT, which Dustwipe never touches", async () => {
    const state = emptyState(await readWallet(account({ amount: "1", decimals: 0, nft: { supply: "1" } })));

    expect(state?.title).toBe("Nothing to clean");
  });

  it("says only Protected tokens were found, and names how many are kept", async () => {
    const state = emptyState(await readWallet(account({ address: "UsdcAccount", mint: USDC })));

    expect(state?.title).toBe("Nothing to clean");
    expect(state?.message).toMatch(/1 token Dustwipe always keeps/);
    expect(state?.message).toMatch(/SOL, stablecoins/);
  });

  it("has no empty state while there is a holding to decide on", async () => {
    expect(emptyState(await readWallet(account({})))).toBeUndefined();
  });

  it("has no empty state when Empty accounts can still be closed for their rent", async () => {
    expect(emptyState(await readWallet(account({ amount: "0" })))).toBeUndefined();
  });
});
