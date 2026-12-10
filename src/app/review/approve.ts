/**
 * From a review to transactions on the chain: build them with the engine, simulate them and
 * drop what would fail (with a plain-language reason) before the wallet is asked, then sign,
 * send and confirm. "Retry failed" runs the same steps for the failed holdings only.
 */
import {
  assertSafePlan,
  buildTransactions,
  explainFailure,
  type Address,
  type PlannedTransaction,
  type PriorityFees,
  type Review,
  type TransactionPlan,
} from "@/engine";
import type { Chain } from "@/adapters/chain";

/** Holdings left out because their transaction would fail. */
export interface Dropped {
  accounts: Address[];
  reason: string;
}

export interface Prepared {
  /** What the approve button sends (Sells, until they are built, are listed but not ready). */
  plan: TransactionPlan;
  dropped: Dropped[];
}

/** Simulate-and-drop rounds; each round drops at least one holding. */
const MAX_ROUNDS = 4;

/**
 * Builds and simulates the transactions. When a simulation points at one holding, only that
 * holding is dropped and the rest are rebuilt; otherwise the whole transaction is dropped.
 */
export async function prepareTransactions({
  owner,
  review,
  fees,
  chain,
  only,
}: {
  owner: Address;
  review: Review;
  fees: PriorityFees;
  chain: Chain;
  only?: readonly Address[];
}): Promise<Prepared> {
  const dropped: Dropped[] = [];
  let included = only;
  for (let round = 0; ; round++) {
    const plan = await buildTransactions({ owner, review, fees, only: included });
    const ready = plan.transactions.filter((tx) => tx.ready);
    const errors = await chain.simulate(owner, ready);
    const failing = ready.flatMap((tx, i) => (errors[i] ? [{ tx, error: errors[i] }] : []));
    if (failing.length === 0) return { plan, dropped };

    const excluded = new Set<Address>();
    for (const { tx, error } of failing) {
      const { account, reason } = explainFailure(tx, error);
      // On the last round, drop whole transactions so the loop ends.
      const accounts = account && round < MAX_ROUNDS - 1 ? [account] : tx.holdings;
      dropped.push({ accounts, reason });
      for (const a of accounts) excluded.add(a);
    }
    const all = plan.transactions.flatMap((tx) => tx.holdings);
    included = all.filter((account) => !excluded.has(account));
    if (included.length === 0) return { plan: { transactions: [] }, dropped };
  }
}

export interface TransactionResult {
  transaction: PlannedTransaction;
  status: "done" | "failed";
  /** Plain language, for failures. */
  reason?: string;
  explorerUrl?: string;
}

const SELL_NOT_READY = "Selling isn't connected yet, so nothing was sent for this one.";

/** One approval in the wallet for everything ready to send, then send and confirm. */
export async function approveTransactions({
  owner,
  plan,
  chain,
}: {
  owner: Address;
  plan: TransactionPlan;
  chain: Chain;
}): Promise<TransactionResult[]> {
  // The engine checked this when it built the plan; check again right before the wallet sees it.
  assertSafePlan(owner, plan);
  const ready = plan.transactions.filter((tx) => tx.ready);
  const outcomes = ready.length > 0 ? await chain.signAndSend(owner, ready) : [];
  return plan.transactions.map((transaction) => {
    if (!transaction.ready) return { transaction, status: "failed", reason: SELL_NOT_READY };
    const outcome = outcomes[ready.indexOf(transaction)];
    const explorerUrl = outcome.signature ? chain.explorerUrl(outcome.signature) : undefined;
    if (outcome.status === "done") return { transaction, status: "done", explorerUrl };
    const reason = outcome.reason ?? explainFailure(transaction, outcome.error).reason;
    return { transaction, status: "failed", reason, explorerUrl };
  });
}

/** The review without the dropped holdings, so its totals count only what will be sent. */
export function withoutHoldings(review: Review, accounts: ReadonlySet<Address>): Review {
  const keep = <T extends { account: Address }>(items: T[]) => items.filter((item) => !accounts.has(item.account));
  const sum = (items: { backLamports: bigint }[]) => items.reduce((total, item) => total + item.backLamports, 0n);
  const rentSum = (items: { rentLamports: bigint }[]) => items.reduce((total, item) => total + item.rentLamports, 0n);
  const sell = keep(review.sell.items);
  const burnAndReclaim = keep(review.burnAndReclaim.items);
  const close = keep(review.close.accounts);
  return {
    ...review,
    sell: { items: sell, backLamports: sum(sell) },
    burnAndReclaim: { items: burnAndReclaim, backLamports: sum(burnAndReclaim) },
    close: { accounts: close, backLamports: rentSum(close) },
  };
}
