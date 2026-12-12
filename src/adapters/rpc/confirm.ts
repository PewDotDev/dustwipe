/**
 * Confirms sent transactions by polling over HTTP, in place of web3.js `confirmTransaction`, which
 * only checks a signature after its websocket subscription is up. The browser reaches Solana
 * through the /api/rpc proxy, which has no websocket, so that would never confirm anything.
 *
 * One watcher per blockhash: every signature waiting on it is checked in a single
 * `getSignatureStatuses` call per tick, so sending many transactions doesn't flood the RPC.
 */
import { TransactionExpiredBlockheightExceededError, type Connection, type TransactionError } from "@solana/web3.js";

export type StatusReader = Pick<Connection, "getSignatureStatuses" | "getBlockHeight">;

export interface SignatureWatcher {
  /** Resolves once the signature is confirmed (`err` set when it landed and failed); throws the
   * blockhash-expired error when it never landed, or the RPC's error when polling keeps failing. */
  confirm(signature: string): Promise<{ err: TransactionError | null }>;
}

interface Waiting {
  resolve: (result: { err: TransactionError | null }) => void;
  reject: (error: unknown) => void;
}

export function watchSignatures(
  reader: StatusReader,
  lastValidBlockHeight: number,
  { intervalMs = 1500, maxFailures = 10 }: { intervalMs?: number; maxFailures?: number } = {},
): SignatureWatcher {
  const waiting = new Map<string, Waiting[]>();
  let running = false;

  function settle(signature: string, outcome: { err: TransactionError | null } | { error: unknown }) {
    for (const waiter of waiting.get(signature) ?? []) {
      if ("error" in outcome) waiter.reject(outcome.error);
      else waiter.resolve(outcome);
    }
    waiting.delete(signature);
  }

  async function check() {
    const signatures = [...waiting.keys()];
    const { value } = await reader.getSignatureStatuses(signatures);
    signatures.forEach((signature, i) => {
      const status = value[i];
      if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) {
        settle(signature, { err: status.err });
      }
    });
  }

  async function poll() {
    let failures = 0;
    while (waiting.size > 0) {
      try {
        await check();
        if (waiting.size === 0) break;
        if ((await reader.getBlockHeight("confirmed")) > lastValidBlockHeight) {
          // One last look: a transaction may have landed between the two reads.
          await check();
          for (const signature of [...waiting.keys()]) {
            settle(signature, { error: new TransactionExpiredBlockheightExceededError(signature) });
          }
          break;
        }
        failures = 0;
      } catch (error) {
        if (++failures >= maxFailures) {
          for (const signature of [...waiting.keys()]) settle(signature, { error });
          break;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
    running = false;
  }

  return {
    confirm(signature) {
      return new Promise((resolve, reject) => {
        waiting.set(signature, [...(waiting.get(signature) ?? []), { resolve, reject }]);
        if (!running) {
          running = true;
          // Start on the next microtask, so signatures sent together are checked together.
          queueMicrotask(() => void poll());
        }
      });
    },
  };
}
