import { describe, expect, it } from "vitest";
import { buildCards } from "./index";
import { createFixtureAdapters, type WalletFixture } from "../adapters/fixture";

type AccountFixture = WalletFixture["tokenAccounts"][number];

const OWNER = "TestWa11et111111111111111111111111111111111";
const JUNK_MINT = "JunkMint11111111111111111111111111111111111";

let nextAccount = 0;
function holding(overrides: Partial<AccountFixture> = {}): AccountFixture {
  nextAccount += 1;
  return {
    address: `TestAccount${nextAccount}`,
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

async function readWallet(...tokenAccounts: AccountFixture[]) {
  const { wallet, market } = createFixtureAdapters({
    wallet: { owner: OWNER, tokenAccounts },
    market: { solUsd: 150, tokens: {} },
    quotes: { quotes: {} },
  });
  return buildCards({ owner: OWNER, wallet, market });
}

describe("reading holdings: what gets a card", () => {
  it("leaves out an NFT (no decimals, supply of one) entirely", async () => {
    const view = await readWallet(
      holding({ address: "NftAccount", mint: "NftMint", amount: "1", decimals: 0, nft: { supply: "1" } }),
      holding({ address: "JunkAccount" }),
    );

    expect(view.cards.map((card) => card.account)).toEqual(["JunkAccount"]);
  });

  it("leaves out anything else that looks like an NFT", async () => {
    const view = await readWallet(
      holding({
        address: "CollectionItem",
        mint: "CollectionMint",
        amount: "1",
        decimals: 0,
        nft: { supply: "20", hasCollectionOrEditionMetadata: true },
      }),
      holding({ address: "UnknownSupplySingle", mint: "SingleMint", amount: "1", decimals: 0, nft: {} }),
      holding({ address: "JunkAccount" }),
    );

    expect(view.cards.map((card) => card.account)).toEqual(["JunkAccount"]);
  });

  it("gives Protected tokens (wrapped SOL, stablecoins, staked SOL) no card and keeps them", async () => {
    const view = await readWallet(
      holding({ address: "WsolAccount", mint: "So11111111111111111111111111111111111111112", decimals: 9 }),
      holding({ address: "UsdcAccount", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" }),
      holding({
        address: "PyusdAccount",
        mint: "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo",
        program: "token-2022",
      }),
      holding({ address: "JitoSolAccount", mint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", decimals: 9 }),
      holding({ address: "JunkAccount" }),
    );

    expect(view.cards.map((card) => card.account)).toEqual(["JunkAccount"]);
    expect(view.protectedTokens.map((token) => token.account)).toEqual([
      "WsolAccount",
      "UsdcAccount",
      "PyusdAccount",
      "JitoSolAccount",
    ]);
  });

  it("gathers Empty accounts for closing, with each account's actual rent, instead of showing cards", async () => {
    const view = await readWallet(
      holding({ address: "EmptyJunk", mint: "EmptyJunkMint", amount: "0", rentLamports: "2039280" }),
      holding({
        address: "EmptyToken2022",
        mint: "EmptyT22Mint",
        amount: "0",
        program: "token-2022",
        rentLamports: "2074080",
      }),
      holding({
        address: "EmptyWsol",
        mint: "So11111111111111111111111111111111111111112",
        amount: "0",
        decimals: 9,
      }),
      holding({ address: "JunkAccount" }),
    );

    expect(view.cards.map((card) => card.account)).toEqual(["JunkAccount"]);
    expect(view.protectedTokens).toEqual([]);
    expect(view.emptyAccounts).toMatchObject([
      { account: "EmptyJunk", mint: "EmptyJunkMint", program: "token", rentLamports: 2039280n },
      { account: "EmptyToken2022", mint: "EmptyT22Mint", program: "token-2022", rentLamports: 2074080n },
      {
        account: "EmptyWsol",
        mint: "So11111111111111111111111111111111111111112",
        program: "token",
        rentLamports: 2039280n,
      },
    ]);
  });

  it("marks a Frozen holding Keep only and explains why", async () => {
    const view = await readWallet(holding({ address: "FrozenJunk", frozen: true }), holding({ address: "JunkAccount" }));

    expect(view.cards.map(({ account, keepOnly }) => ({ account, keepOnly }))).toEqual([
      {
        account: "FrozenJunk",
        keepOnly: {
          reason: "frozen",
          message: "The token's creator froze this in your wallet. Nothing can remove it, but it can't harm you.",
        },
      },
      { account: "JunkAccount", keepOnly: undefined },
    ]);
  });

  it("still closes a frozen account once it is empty", async () => {
    const view = await readWallet(holding({ address: "FrozenEmpty", mint: "FrozenMint", amount: "0", frozen: true }));

    expect(view.cards).toEqual([]);
    expect(view.emptyAccounts.map((empty) => empty.account)).toEqual(["FrozenEmpty"]);
  });

  it("records each holding's actual rent, not a fixed amount", async () => {
    const view = await readWallet(
      holding({ address: "PlainAccount", rentLamports: "2039280" }),
      holding({ address: "BiggerToken2022Account", program: "token-2022", rentLamports: "2157600" }),
    );

    expect(view.cards.map(({ account, rentLamports }) => ({ account, rentLamports }))).toEqual([
      { account: "PlainAccount", rentLamports: 2039280n },
      { account: "BiggerToken2022Account", rentLamports: 2157600n },
    ]);
  });

  it("marks a Token-2022 holding whose rules block closing Keep only", async () => {
    const view = await readWallet(
      holding({
        address: "ConfidentialToken2022",
        program: "token-2022",
        extensions: { closeBlockers: ["confidentialTransferAccount"] },
      }),
      holding({ address: "JunkAccount" }),
    );

    expect(view.cards.map(({ account, keepOnly }) => ({ account, keepOnly }))).toEqual([
      {
        account: "ConfidentialToken2022",
        keepOnly: { reason: "token-rules", message: "This token's rules stop Dustwipe from removing it, so it stays in your wallet." },
      },
      { account: "JunkAccount", keepOnly: undefined },
    ]);
  });

  it("does not offer to close an empty Token-2022 account whose rules block closing", async () => {
    const view = await readWallet(
      holding({
        address: "EmptyConfidential",
        amount: "0",
        program: "token-2022",
        extensions: { closeBlockers: ["confidentialTransferAccount"] },
      }),
    );

    expect(view.emptyAccounts).toEqual([]);
    expect(view.cards.map(({ account, keepOnly }) => ({ account, reason: keepOnly?.reason }))).toEqual([
      { account: "EmptyConfidential", reason: "token-rules" },
    ]);
  });

  it("keeps the Token-2022 rules that only limit how a holding is removed on its card", async () => {
    const view = await readWallet(
      holding({
        address: "FeeToken",
        program: "token-2022",
        extensions: { transferFee: { withheldAmount: "1500" } },
      }),
      holding({ address: "HookToken", program: "token-2022", extensions: { transferHook: true } }),
      holding({ address: "SoulboundToken", program: "token-2022", extensions: { nonTransferable: true } }),
    );

    expect(
      view.cards.map(({ account, program, keepOnly, extensions }) => ({ account, program, keepOnly, extensions })),
    ).toEqual([
      {
        account: "FeeToken",
        program: "token-2022",
        keepOnly: undefined,
        extensions: { transferFee: { withheldAmount: 1500n } },
      },
      { account: "HookToken", program: "token-2022", keepOnly: undefined, extensions: { transferHook: true } },
      {
        account: "SoulboundToken",
        program: "token-2022",
        keepOnly: undefined,
        extensions: { nonTransferable: true },
      },
    ]);
  });

  it("marks a holding whose token can't be burned Keep only, but still closes it once empty", async () => {
    const view = await readWallet(
      holding({ address: "PausedHolding", program: "token-2022", extensions: { burnBlockers: ["paused"] } }),
      holding({ address: "PausedEmpty", program: "token-2022", amount: "0", extensions: { burnBlockers: ["paused"] } }),
    );

    expect(view.cards.map(({ account, keepOnly }) => ({ account, reason: keepOnly?.reason }))).toEqual([
      { account: "PausedHolding", reason: "token-rules" },
    ]);
    expect(view.emptyAccounts.map((empty) => empty.account)).toEqual(["PausedEmpty"]);
  });
});
