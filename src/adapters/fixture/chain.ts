/**
 * Demo mode's chain: nothing is signed or sent. Every transaction passes simulation and "lands"
 * after a short pause, except that the first approval has one plausible failure, so the results
 * screen shows a failed row and Retry failed: a sale whose price moved (Jupiter's slippage error),
 * or, with no sales queued, a batch that ran out of compute. Retrying always succeeds.
 * Recent priority fees are quiet.
 */
import { closesAfterFailedSales, type Chain, type PlannedTransaction, type PriorityFees, type SendOutcome } from "@/engine";

export const quietPriorityFees: PriorityFees = { getRecentPrioritizationFees: async () => [] };

const JUPITER_PROGRAM = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
/** Jupiter's SlippageToleranceExceeded. */
const SLIPPAGE_EXCEEDED = 6001;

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
      const outcomes = transactions.map((_, i): SendOutcome => {
        const signature = `demo-${Date.now()}-${approvals}-${i}`;
        return failing.has(i) ? { status: "failed", signature, error: failing.get(i) } : { status: "done", signature };
      });
      // As the real chain does: a close sent after a sale that failed is held back.
      const landed = outcomes.map((outcome) => outcome.status === "done");
      for (const i of closesAfterFailedSales(transactions, landed)) outcomes[i] = { status: "not-sent" };
      return outcomes;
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
    const swap = transactions[sell].instructions.findIndex((ix) => ix.programId === JUPITER_PROGRAM);
    failures.set(sell, { InstructionError: [swap, { Custom: SLIPPAGE_EXCEEDED }] });
  } else if (transactions.length > 1) {
    failures.set(transactions.length - 1, { InstructionError: [0, "ComputationalBudgetExceeded"] });
  }
  return failures;
}
