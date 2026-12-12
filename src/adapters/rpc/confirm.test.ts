import { TransactionExpiredBlockheightExceededError, type SignatureStatus } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import { watchSignatures, type StatusReader } from "./confirm";

const LAST_VALID = 100;

/** A fake RPC: `statuses[signature]` is what each poll returns, one entry per poll (the last repeats). */
function rpc(statuses: Record<string, (Partial<SignatureStatus> | null)[]>, heights: number[] = [50]) {
  let poll = 0;
  let heightPoll = 0;
  const reader = {
    getSignatureStatuses: vi.fn(async (signatures: string[]) => {
      const at = poll++;
      return {
        context: { slot: 1 },
        value: signatures.map((s) => {
          const list = statuses[s] ?? [null];
          return (list[Math.min(at, list.length - 1)] ?? null) as SignatureStatus | null;
        }),
      };
    }),
    getBlockHeight: vi.fn(async () => heights[Math.min(heightPoll++, heights.length - 1)]),
  } satisfies StatusReader;
  return reader;
}

const confirmed = { confirmationStatus: "confirmed", err: null } as const;

describe("confirming sent transactions by polling over HTTP (the RPC proxy has no websocket)", () => {
  it("resolves once the signature is confirmed", async () => {
    const reader = rpc({ a: [null, { confirmationStatus: "processed", err: null }, confirmed] });

    const result = await watchSignatures(reader, LAST_VALID, { intervalMs: 0 }).confirm("a");

    expect(result).toEqual({ err: null });
  });

  it("reports the transaction's error when it landed and failed", async () => {
    const reader = rpc({ a: [{ confirmationStatus: "confirmed", err: { InstructionError: [0, "Custom"] } }] });

    const result = await watchSignatures(reader, LAST_VALID, { intervalMs: 0 }).confirm("a");

    expect(result).toEqual({ err: { InstructionError: [0, "Custom"] } });
  });

  it("throws the blockhash-expired error once the block height passes and the transaction never landed", async () => {
    const reader = rpc({ a: [null] }, [90, 99, 101]);

    const error = await watchSignatures(reader, LAST_VALID, { intervalMs: 0 })
      .confirm("a")
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TransactionExpiredBlockheightExceededError);
  });

  it("still reports a transaction that landed just before the blockhash expired", async () => {
    // Not seen on the first poll, then the height has passed, but the final check finds it.
    const reader = rpc({ a: [null, confirmed] }, [101]);

    const result = await watchSignatures(reader, LAST_VALID, { intervalMs: 0 }).confirm("a");

    expect(result).toEqual({ err: null });
  });

  it("checks every waiting signature in one call, so many transactions don't flood the RPC", async () => {
    const reader = rpc({ a: [null, confirmed], b: [null, confirmed], c: [null, confirmed] });
    const watcher = watchSignatures(reader, LAST_VALID, { intervalMs: 0 });

    await Promise.all(["a", "b", "c"].map((s) => watcher.confirm(s)));

    expect(reader.getSignatureStatuses.mock.calls[0][0]).toEqual(["a", "b", "c"]);
    expect(reader.getSignatureStatuses.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it("keeps polling through a passing RPC hiccup", async () => {
    const reader = rpc({ a: [confirmed] });
    reader.getSignatureStatuses.mockRejectedValueOnce(new Error("fetch failed"));

    const result = await watchSignatures(reader, LAST_VALID, { intervalMs: 0 }).confirm("a");

    expect(result).toEqual({ err: null });
  });

  it("gives up with the RPC's error when it keeps failing", async () => {
    const reader = rpc({ a: [confirmed] });
    reader.getSignatureStatuses.mockRejectedValue(new Error("fetch failed"));

    const error = await watchSignatures(reader, LAST_VALID, { intervalMs: 0, maxFailures: 3 })
      .confirm("a")
      .catch((e: unknown) => e);

    expect(error).toEqual(new Error("fetch failed"));
  });
});
