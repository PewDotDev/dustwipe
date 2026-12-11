/**
 * The review screen: the Queue as rows and totals, with Removes swiped before their quote
 * arrived settled first. The fees come from the transaction plan (./transactions).
 */
import type { Address, SwapQuoter } from "./ports";
import { confirmCard, type Card, type CleanupView, type EmptyAccount } from "./cards";
import { decisions, type QueueState } from "./queue";
import { removeOutcome } from "./removing";
import { lamportsToUsd } from "./money";
import type { TransactionPlan } from "./transactions";

/** One queued holding on the review screen. */
export interface ReviewCard {
  account: Address;
  /** The card as it is now. */
  card: Card;
  /** What this holding brings back before network fees: the sale's output plus Rent, or Rent alone. */
  backLamports: bigint;
}

export interface ReviewRow {
  items: ReviewCard[];
  /** The row's total before network fees, in lamports. */
  backLamports: bigint;
}

export interface Review {
  /** "Sell N". */
  sell: ReviewRow;
  /** "Burn & reclaim N". */
  burnAndReclaim: ReviewRow;
  /** "Close N empty accounts", with their actual Rent. */
  close: { accounts: EmptyAccount[]; backLamports: bigint };
  /** "Keep N": kept or never swiped cards, plus the Protected tokens (counted, never shown). */
  keep: { cards: Card[]; count: number };
  /** "Can't remove N": Frozen holdings and holdings whose token rules block removing them. */
  cantRemove: { cards: Card[]; count: number };
  /** Removes still waiting for the quote that settles them to Sell or Burn & reclaim. */
  unsettled: ReviewCard[];
}

/**
 * The Queue as the review screen shows it: one row per Action, judged against the latest
 * version of each card. Every row counts what it gets back before network fees, at each
 * account's actual Rent; the fees come from the transaction plan (see `reviewTotals`).
 */
export function reviewQueue(state: QueueState, view: CleanupView, cards: readonly Card[]): Review {
  const decided = decisions(state);
  const sell: ReviewCard[] = [];
  const burnAndReclaim: ReviewCard[] = [];
  const unsettled: ReviewCard[] = [];
  const keep: Card[] = [];
  const cantRemove: Card[] = [];
  const byAccount = new Map(cards.map((card) => [card.account, card]));
  for (const { account, intent, how } of decided.values()) {
    const card = byAccount.get(account);
    if (!card || card.keepOnly || intent === "keep") continue;
    const { action } = removeOutcome(card, how);
    if (action === "sell") sell.push({ account, card, backLamports: card.sale!.quote!.outLamports + card.rentLamports });
    else if (action === "burn-and-reclaim") burnAndReclaim.push({ account, card, backLamports: card.rentLamports });
    else unsettled.push({ account, card, backLamports: card.rentLamports });
  }
  for (const card of cards) {
    if (card.keepOnly) cantRemove.push(card);
    else if (decided.get(card.account)?.intent !== "remove") keep.push(card);
  }
  const total = (items: { backLamports: bigint }[]) => items.reduce((sum, item) => sum + item.backLamports, 0n);
  return {
    sell: { items: sell, backLamports: total(sell) },
    burnAndReclaim: { items: burnAndReclaim, backLamports: total(burnAndReclaim) },
    close: {
      accounts: view.emptyAccounts,
      backLamports: view.emptyAccounts.reduce((sum, { rentLamports }) => sum + rentLamports, 0n),
    },
    keep: { cards: keep, count: keep.length + view.protectedTokens.length },
    cantRemove: { cards: cantRemove, count: cantRemove.length },
    unsettled,
  };
}

export interface SettleRemovesInput {
  owner: Address;
  state: QueueState;
  cards: readonly Card[];
  quoter: SwapQuoter;
  solUsd: number;
}

/**
 * Settles every Remove swiped before its quote arrived: fetches the quote for each and returns
 * the cards with those confirmed, so the review shows them as Sell or Burn & reclaim. Only those
 * Removes are quoted. A quote that can't be fetched leaves its card waiting (in `failed`).
 */
export async function settleRemoves({
  owner,
  state,
  cards,
  quoter,
  solUsd,
}: SettleRemovesInput): Promise<{ cards: Card[]; failed: Address[] }> {
  const decided = decisions(state);
  const waiting = (card: Card) => {
    const decision = decided.get(card.account);
    return decision?.intent === "remove" && removeOutcome(card, decision.how).action === "undecided";
  };
  const failed: Address[] = [];
  const settled = await Promise.all(
    cards.map(async (card) => {
      if (!waiting(card)) return card;
      try {
        return await confirmCard({ owner, card, quoter, solUsd });
      } catch {
        failed.push(card.account);
        return card;
      }
    }),
  );
  return { cards: settled, failed: cards.filter((card) => failed.includes(card.account)).map((card) => card.account) };
}

export interface ReviewTotals {
  /** "Network fees": what the plan's transactions are expected to cost, priority fees included. */
  networkFeesLamports: bigint;
  /** "You get back": every row's total less the network fees. */
  youGetBackLamports: bigint;
  youGetBackUsd: number;
  /** N in "Approve in wallet · N transactions". */
  transactions: number;
  /** False while a Remove still waits for its quote, or when there is nothing to approve. */
  canApprove: boolean;
}

/** The review screen's totals, with the network fees taken from the transaction plan. */
export function reviewTotals(review: Review, plan: TransactionPlan, solUsd: number): ReviewTotals {
  const networkFeesLamports = plan.transactions.reduce((sum, tx) => sum + tx.feeLamports, 0n);
  const backLamports = review.sell.backLamports + review.burnAndReclaim.backLamports + review.close.backLamports;
  const youGetBackLamports = backLamports - networkFeesLamports;
  return {
    networkFeesLamports,
    youGetBackLamports,
    youGetBackUsd: lamportsToUsd(youGetBackLamports, solUsd),
    transactions: plan.transactions.length,
    canApprove: review.unsettled.length === 0 && plan.transactions.length > 0,
  };
}
