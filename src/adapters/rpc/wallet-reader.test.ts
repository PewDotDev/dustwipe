import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCards, describeProblem } from "@/engine";
import { createFixtureAdapters } from "../fixture";
import { createRpcWalletReader } from "./wallet-reader";

const OWNER = "TestWa11et111111111111111111111111111111111";

function market() {
  return createFixtureAdapters({
    wallet: { owner: OWNER, tokenAccounts: [] },
    market: { solUsd: 150, tokens: {} },
    quotes: { quotes: {} },
  }).market;
}

function rpcAnswers(status: number, body: unknown) {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(body, { status })));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("reading the wallet through the RPC: what the user is told when it fails", () => {
  // The public mainnet RPC answers every browser request this way.
  it("says the request was turned down, not that the network didn't answer, when the RPC refuses it", async () => {
    rpcAnswers(403, { jsonrpc: "2.0", error: { code: 403, message: "Access forbidden" }, id: 1 });

    const error = await buildCards({ owner: OWNER, wallet: createRpcWalletReader("http://rpc.test"), market: market() }).catch(
      (e: unknown) => e,
    );

    const problem = describeProblem(error);
    expect(problem.title).toBe("Couldn't read your wallet");
    expect(problem.message).not.toMatch(/didn't answer/);
    expect(problem.message).toMatch(/turned .*down/);
    expect(problem.message).toMatch(/Nothing in your wallet changed/);
  });

  it("says the network is busy when the RPC rate limits", async () => {
    rpcAnswers(429, { jsonrpc: "2.0", error: { code: 429, message: "Too many requests" }, id: 1 });

    const error = await buildCards({ owner: OWNER, wallet: createRpcWalletReader("http://rpc.test"), market: market() }).catch(
      (e: unknown) => e,
    );

    expect(describeProblem(error).message).toMatch(/Solana network is busy/);
  });

  it("still says the network didn't answer when the RPC fails on its side", async () => {
    rpcAnswers(502, { error: "Bad gateway" });

    const error = await buildCards({ owner: OWNER, wallet: createRpcWalletReader("http://rpc.test"), market: market() }).catch(
      (e: unknown) => e,
    );

    expect(describeProblem(error).message).toMatch(/Solana network didn't answer/);
  });
});
