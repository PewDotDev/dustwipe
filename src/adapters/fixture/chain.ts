/**
 * Demo mode's chain: nothing is signed or sent. Every transaction passes simulation and "lands"
 * after a short pause, except that the first approval has one plausible failure, so the results
 * screen shows a failed row and Retry failed: a sale whose price moved (Jupiter's slippage error),
 * or, with no sales queued, a batch that ran out of compute. Retrying always succeeds.
 * Recent priority fees are quiet.
 */
import type { PlannedTransaction, PriorityFees } from "@/engine";
import type { Chain, SendOutcome } from "../chain";

export const quietPriorityFees: PriorityFees = { getRecentPrioritizationFees: async () => [] };

const JUPITER_PROGRAM = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
/** Jupiter's SlippageToleranceExceeded. */
const SLIPPAGE_EXCEEDED = 6001;
/** The Token program's NonNativeHasBalance: closing an account that still holds tokens. */
const HAS_BALANCE = 0xb;

export function createDemoChain({ landMs = 900 }: { landMs?: number } = {}): Chain {
  let approvals = 0;
  return {
    demo: true,
    async simulate(_owner, transactions) {
      return transactions.map(() => ({ error: null }));
    },
    async signAndSend(_owner, transactions) {
      await new Promise((resolve) => setTimeout(resolve, landMs));
      const failing = ++approvals === 1 ? firstApprovalFailures(transactions) : new Map<number, unknown>();
      return transactions.map((_, i): SendOutcome => {
        const signature = `demo-${Date.now()}-${approvals}-${i}`;
        return failing.has(i) ? { status: "failed", signature, error: failing.get(i) } : { status: "done", signature };
      });
    },
    promptsFor(count) {
      return Math.min(count, 1);
    },
    explorerUrl() {
      return undefined;
    },
  };
}

/** Transaction index → Solana's error, for the failures of the first approval. */
function firstApprovalFailures(transactions: PlannedTransaction[]): Map<number, unknown> {
  const failures = new Map<number, unknown>();
  const sell = transactions.findIndex((tx) => tx.kind === "sell");
  if (sell >= 0) {
    const tx = transactions[sell];
    const swap = tx.instructions.findIndex((ix) => ix.programId === JUPITER_PROGRAM);
    failures.set(sell, { InstructionError: [swap, { Custom: SLIPPAGE_EXCEEDED }] });
    // Its account still holds the tokens, so a close sent after the sale fails too.
    const holding = tx.holdings[0];
    transactions.forEach((other, i) => {
      if (!other.afterSale || !other.holdings.includes(holding)) return;
      const close = other.instructions.findIndex((ix) => ix.accounts[0]?.pubkey === holding);
      failures.set(i, { InstructionError: [close, { Custom: HAS_BALANCE }] });
    });
  } else if (transactions.length > 1) {
    failures.set(transactions.length - 1, { InstructionError: [0, "ComputationalBudgetExceeded"] });
  }
  return failures;
}
