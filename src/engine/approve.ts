/**
 * The last stage, from a review to transactions on the chain through the Chain port: build
 * them, simulate them and drop what would fail (with a plain-language reason) before the wallet
 * is asked, then sign, send and confirm. "Retry failed" runs the same steps for the failed holdings only.
 */
import type { Address, Chain, PriorityFees, SwapQuoter } from "./ports";
import type { Review } from "./review";
import {
  assertSafePlan,
  buildTransactions,
  explainFailure,
  withSimulatedComputeUnits,
  type PlannedTransaction,
  type TransactionPlan,
  type TransactionStatus,
} from "./transactions";

/** Holdings left out because their transaction would fail, or because a Sell can't go ahead now. */
export interface Dropped {
  accounts: Address[];
  reason: string;
}

export interface Prepared {
  /** What the approve button sends, with compute unit limits from simulation. */
  plan: TransactionPlan;
  dropped: Dropped[];
}

/** Simulate-and-drop rounds; each round drops at least one holding. */
const MAX_ROUNDS = 4;

/**
 * Builds the transactions (Sells with fresh Jupiter quotes) and simulates them. When a
 * simulation points at one holding, only that holding is dropped and the rest are rebuilt;
 * otherwise the whole transaction is dropped. Once everything passes, each transaction's compute
 * unit limit is set from what its simulation used. Closes of sold accounts that run after their
 * sale can't be simulated beforehand and are sent as built.
 */
export async function prepareTransactions({
  owner,
  review,
  fees,
  quoter,
  chain,
  only,
  sold,
}: {
  owner: Address;
  review: Review;
  fees: PriorityFees;
  quoter: SwapQuoter;
  chain: Chain;
  only?: readonly Address[];
  /** Sold holdings whose close after the sale failed: only closed (see `retryOf`). */
  sold?: readonly Address[];
}): Promise<Prepared> {
  const dropped: Dropped[] = [];
  let included = only;
  for (let round = 0; ; round++) {
    const plan = await buildTransactions({ owner, review, fees, quoter, only: included, sold });
    dropped.push(...plan.leftOut);
    const checked = plan.transactions.filter((tx) => !tx.afterSale);
    const simulations = await chain.simulate(owner, checked);
    const failing = checked.flatMap((tx, i) => (simulations[i].error ? [{ tx, error: simulations[i].error }] : []));
    if (failing.length === 0) {
      const units = plan.transactions.map((tx) => simulations[checked.indexOf(tx)]?.unitsConsumed);
      return { plan: withSimulatedComputeUnits({ ...plan, leftOut: [] }, units), dropped };
    }

    const excluded = new Set<Address>();
    for (const { tx, error } of failing) {
      const { account, reason } = explainFailure(tx, error);
      // On the last round, drop whole transactions so the loop ends.
      const accounts = account && round < MAX_ROUNDS - 1 ? [account] : tx.holdings;
      dropped.push({ accounts, reason });
      for (const a of accounts) excluded.add(a);
    }
    const all = plan.transactions.flatMap((tx) => tx.holdings);
    included = [...new Set(all)].filter((account) => !excluded.has(account));
    if (included.length === 0) return { plan: { transactions: [], leftOut: [] }, dropped };
  }
}

export interface TransactionResult {
  transaction: PlannedTransaction;
  status: TransactionStatus;
  /** Plain language, for failures. */
  reason?: string;
  explorerUrl?: string;
}

/** One approval in the wallet for everything in the plan, then send and confirm. */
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
  const outcomes = plan.transactions.length > 0 ? await chain.signAndSend(owner, plan.transactions) : [];
  const landedSales = new Set(
    plan.transactions.flatMap((tx, i) => (tx.kind === "sell" && outcomes[i].status === "done" ? tx.holdings : [])),
  );
  return plan.transactions.flatMap((transaction, i): TransactionResult[] => {
    const outcome = outcomes[i];
    if (outcome.status === "not-sent") {
      // Closes only of accounts whose sale failed: retrying the sale plans the close again.
      if (!transaction.holdings.some((holding) => landedSales.has(holding))) return [];
      return [{ transaction, status: "failed", reason: CLOSE_HELD_BACK }];
    }
    const explorerUrl = outcome.signature ? chain.explorerUrl(outcome.signature) : undefined;
    if (outcome.status === "done") return [{ transaction, status: "done", explorerUrl }];
    const reason = outcome.reason ?? explainFailure(transaction, outcome.error).reason;
    return [{ transaction, status: "failed", reason, explorerUrl }];
  });
}

const CLOSE_HELD_BACK =
  "Not sent, because a sale it closes after didn't go through. Retry failed closes the accounts that were sold.";

/**
 * The closes sent after their sale (`afterSale`) that must be held back: those closing an
 * account whose Sell didn't land, which would only fail. `landed` lines up with `transactions`.
 */
export function closesAfterFailedSales(transactions: readonly PlannedTransaction[], landed: readonly boolean[]): number[] {
  const unsold = new Set(transactions.flatMap((tx, i) => (tx.kind === "sell" && !landed[i] ? tx.holdings : [])));
  return transactions.flatMap((tx, i) => (tx.afterSale && tx.holdings.some((holding) => unsold.has(holding)) ? [i] : []));
}

/**
 * Sells are quoted again right before the wallet is asked: a quote is only good for seconds, and
 * the review may have been open for minutes. Burns and closes don't go stale and are sent as checked.
 */
export async function refreshSells({
  prepared,
  ...input
}: {
  prepared: Prepared;
  owner: Address;
  review: Review;
  fees: PriorityFees;
  quoter: SwapQuoter;
  chain: Chain;
}): Promise<Prepared> {
  if (!prepared.plan.transactions.some((tx) => tx.kind === "sell")) return prepared;
  const fresh = await prepareTransactions({ ...input, only: prepared.plan.transactions.flatMap((tx) => tx.holdings) });
  return { plan: fresh.plan, dropped: [...prepared.dropped, ...fresh.dropped] };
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
