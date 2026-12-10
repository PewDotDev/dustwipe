/**
 * Demo mode's chain: every transaction simulates cleanly and "lands" after a short pause.
 * Nothing is signed or sent. Recent priority fees are quiet.
 */
import type { PriorityFees } from "@/engine";
import type { Chain } from "../chain";

export const quietPriorityFees: PriorityFees = { getRecentPrioritizationFees: async () => [] };

export function createDemoChain(): Chain {
  return {
    async simulate(_owner, transactions) {
      return transactions.map(() => ({ error: null }));
    },
    async signAndSend(_owner, transactions) {
      await new Promise((resolve) => setTimeout(resolve, 900));
      return transactions.map((_, i) => ({ status: "done", signature: `demo-${Date.now()}-${i}` }));
    },
    promptsFor(count) {
      return Math.min(count, 1);
    },
    explorerUrl() {
      return undefined;
    },
  };
}
