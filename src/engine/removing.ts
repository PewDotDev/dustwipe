/**
 * How a Remove is carried out: Sell or Burn & reclaim, what each brings back, and which
 * holdings are never sold. Shared by the cards, the Queue, the review and the transactions.
 */
import type { Card } from "./cards";
import { CATEGORY_RULES } from "./config";

/** How a Remove is carried out (Glossary: Action): Sell, or Burn & reclaim. */
export type RemoveAction = "sell" | "burn-and-reclaim";

/** Why a holding is never sold, in plain language. */
export interface NeverSold {
  message: string;
  /** True for Scam holdings: Dustwipe refuses for the user's safety (the screens warn). */
  forSafety: boolean;
}

/**
 * Scam holdings are never sold; nor are holdings whose token rules block transfers. The one
 * place that decides it: the Queue, the change-how sheet, the cards and the transactions ask here.
 */
export function whyNeverSold(card: Pick<Card, "category" | "extensions">): NeverSold | undefined {
  if (card.category?.name === "scam") return { message: "Selling disabled for your safety.", forSafety: true };
  if (card.extensions.transferHook || card.extensions.nonTransferable) {
    return { message: "This token's rules stop anyone from selling it, so it can only be burned.", forSafety: false };
  }
  return undefined;
}

export function canNeverSell(card: Card): boolean {
  return whyNeverSold(card) !== undefined;
}

/**
 * What a Remove does to a card, and the SOL it brings back (rent included). A Remove on a card
 * still waiting for its quote is "undecided": it is settled to Sell or Burn & reclaim once the
 * quote arrives, and until then counts only what burning would surely bring back.
 */
export interface RemoveOutcome {
  action: RemoveAction | "undecided";
  backLamports: bigint;
}

/**
 * How a Remove on this card is carried out: Scam, Dead and Dust holdings are burned and their
 * account closed; others go whichever way the quote says returns more. `how` is the user's
 * change-how choice; Sell is only honoured when there is a quote, and never for Scam.
 */
export function removeOutcome(card: Card, how?: RemoveAction): RemoveOutcome {
  const burnBack = card.rentLamports - burnFeeLamports();
  if (canNeverSell(card) || how === "burn-and-reclaim") {
    return { action: "burn-and-reclaim", backLamports: burnBack };
  }
  if (card.category?.provisional) return { action: "undecided", backLamports: burnBack };
  if (card.sale?.quote && (how === "sell" || card.sale.recommended === "sell")) {
    return { action: "sell", backLamports: card.sale.sellTotalLamports };
  }
  return { action: "burn-and-reclaim", backLamports: burnBack };
}

/** One choice in a card's change-how sheet. */
export type RemoveOption =
  | { action: RemoveAction; backLamports: bigint; recommended: boolean }
  /** Sell, while the quote that gives its total is still on its way. */
  | { action: "sell"; pending: true; recommended: false };

/**
 * The honest comparison behind the change-how sheet: Sell and Burn & reclaim with what each
 * brings back, rent included, the better one recommended. Sell is left out for Scam holdings,
 * holdings whose rules block transfers, and holdings nobody would buy; Keep-only cards get none.
 */
export function removeOptions(card: Card): RemoveOption[] {
  if (card.keepOnly) return [];
  const burnBack = card.rentLamports - burnFeeLamports();
  const sellBlocked = canNeverSell(card);
  if (!sellBlocked && card.category?.provisional) {
    return [
      { action: "sell", pending: true, recommended: false },
      { action: "burn-and-reclaim", backLamports: burnBack, recommended: false },
    ];
  }
  if (sellBlocked || !card.sale?.quote) {
    return [{ action: "burn-and-reclaim", backLamports: burnBack, recommended: true }];
  }
  const sellBest = card.sale.recommended === "sell";
  return [
    { action: "sell", backLamports: card.sale.sellTotalLamports, recommended: sellBest },
    { action: "burn-and-reclaim", backLamports: card.sale.burnTotalLamports, recommended: !sellBest },
  ];
}

/** Estimated fees of one sell transaction: the base fee plus the capped priority fee. */
export function sellFeeLamports(): bigint {
  return CATEGORY_RULES.baseFeeLamports + CATEGORY_RULES.priorityFeeCapLamports;
}

/** Estimated share of a batched burn transaction's fees for one holding. */
export function burnFeeLamports(): bigint {
  return sellFeeLamports() / CATEGORY_RULES.burnsPerTransactionEstimate;
}
