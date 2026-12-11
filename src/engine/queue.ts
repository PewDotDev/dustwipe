/**
 * Stage 2 of the cleanup engine: swipe / undo / change-how events -> the Queue and its running
 * totals. Nothing here touches the chain.
 */
import type { Address } from "./ports";
import type { Card, CleanupView } from "./cards";
import { canNeverSell, removeOutcome, type RemoveAction, type RemoveOutcome } from "./removing";

/**
 * Events on the Queue. Cards are named by their token account, since one mint can have several.
 * Nothing here touches the chain: the Queue is only settled into transactions at review.
 */
export type QueueEvent =
  | { type: "remove"; account: Address }
  | { type: "keep"; account: Address }
  | { type: "undo" }
  | { type: "change-how"; account: Address; action: RemoveAction | "keep" }
  /** Swiping the Junk pile left: Burn & reclaim for every holding in it. */
  | { type: "remove-junk-pile" }
  /** Swiping the Junk pile right, or "Review one by one": its holdings become individual cards. */
  | { type: "split-junk-pile" };

/** One swipe (or change-how edit), in the order the user made them. */
export type Swipe = CardSwipe | JunkPileSwipe;

export interface CardSwipe {
  account: Address;
  intent: "remove" | "keep";
  /** Set by a change-how edit: how the Remove is carried out, overriding the card's default. */
  how?: RemoveAction;
}

export interface JunkPileSwipe {
  junkPile: "remove" | "split";
}

export interface QueueState {
  /** The deck's cards, by token account, in the order they are shown. */
  readonly deck: readonly Address[];
  /** Cards whose only Action is Keep (Frozen holdings, blocking token rules). */
  readonly keepOnly: readonly Address[];
  /** Cards that can never be sold: Scam holdings, and holdings whose token rules block transfers. */
  readonly sellBlocked: readonly Address[];
  /** The Junk pile's token accounts; empty when there is no pile. */
  readonly junkPile: readonly Address[];
  /** Every swipe so far, oldest first; undo takes back the newest. */
  readonly swipes: readonly Swipe[];
}

export function startQueue(view: CleanupView): QueueState {
  return {
    deck: view.cards.map((card) => card.account),
    keepOnly: view.cards.filter((card) => card.keepOnly).map((card) => card.account),
    sellBlocked: view.cards.filter(canNeverSell).map((card) => card.account),
    junkPile: view.junkPile?.accounts ?? [],
    swipes: [],
  };
}

export function applyQueueEvent(state: QueueState, event: QueueEvent): QueueState {
  const pile = junkPileState(state);
  const add = (swipe: Swipe) => ({ ...state, swipes: [...state.swipes, swipe] });
  switch (event.type) {
    case "remove":
    case "keep": {
      const decidable = isOnDeck(state, event.account) && !decisions(state).has(event.account);
      if (!decidable || (event.type === "remove" && state.keepOnly.includes(event.account))) return state;
      return add({ account: event.account, intent: event.type });
    }
    case "undo":
      return { ...state, swipes: state.swipes.slice(0, -1) };
    case "remove-junk-pile":
      return pile === "pending" ? add({ junkPile: "remove" }) : state;
    case "split-junk-pile":
      return pile === "pending" ? add({ junkPile: "split" }) : state;
    case "change-how": {
      // Decides the card if it isn't yet, or replaces its decision (from the review screen);
      // undo takes the edit back like any swipe.
      const { account, action } = event;
      if (!isOnDeck(state, account)) return state;
      if (action === "keep") return add({ account, intent: "keep" });
      if (state.keepOnly.includes(account)) return state;
      if (action === "sell" && state.sellBlocked.includes(account)) return state;
      return add({ account, intent: "remove", how: action });
    }
  }
}

/** Whether a card can be swiped on its own: it is in the deck and not hidden in a pending Junk pile. */
function isOnDeck(state: QueueState, account: Address): boolean {
  if (!state.deck.includes(account)) return false;
  return junkPileState(state) !== "pending" || !state.junkPile.includes(account);
}

function junkPileState(state: QueueState): "none" | "pending" | JunkPileSwipe["junkPile"] {
  if (state.junkPile.length === 0) return "none";
  const swipe = state.swipes.find((s): s is JunkPileSwipe => "junkPile" in s);
  return swipe?.junkPile ?? "pending";
}

/** Each decided card's current decision, in the order the cards were first decided. */
export function decisions(state: QueueState): Map<Address, CardSwipe> {
  const decided = new Map<Address, CardSwipe>();
  for (const swipe of state.swipes) {
    if (!("junkPile" in swipe)) decided.set(swipe.account, swipe);
    else if (swipe.junkPile === "remove") {
      for (const account of state.junkPile) decided.set(account, { account, intent: "remove", how: "burn-and-reclaim" });
    }
  }
  return decided;
}

export interface QueuedCard {
  account: Address;
  /** The card as it is now (it may have changed since the swipe, when its quote arrived). */
  card: Card;
  action: "keep" | RemoveOutcome["action"];
  /** SOL this card brings back, rent included; 0 for Keep. */
  backLamports: bigint;
}

export interface QueueSummary {
  /** "X of N": cards decided so far, out of all cards in the deck (a removed Junk pile counts each holding). */
  decided: number;
  total: number;
  /** "Back so far", in lamports, rent included. */
  backSoFarLamports: bigint;
  /** True while the Junk pile is waiting to be swiped; it is then in front of `onScreen`. */
  junkPileOnScreen: boolean;
  /** The token account of the next individual card; undefined once every card is decided. */
  onScreen?: Address;
  /** Every decision so far, in the order the cards were decided. */
  queue: QueuedCard[];
}

/**
 * The Queue's running totals, judged against the latest version of each card (so a Remove
 * swiped before its quote arrived counts for what the quote says once it does).
 */
export function summariseQueue(state: QueueState, cards: readonly Card[]): QueueSummary {
  const byAccount = new Map(cards.map((card) => [card.account, card]));
  const decided = decisions(state);
  const queue: QueuedCard[] = [];
  for (const { account, intent, how } of decided.values()) {
    const card = byAccount.get(account);
    if (!card) continue;
    if (intent === "keep") {
      queue.push({ account, card, action: "keep", backLamports: 0n });
    } else {
      const { action, backLamports } = removeOutcome(card, how);
      queue.push({ account, card, action, backLamports });
    }
  }
  return {
    decided: decided.size,
    total: state.deck.length,
    backSoFarLamports: queue.reduce((sum, item) => sum + item.backLamports, 0n),
    junkPileOnScreen: junkPileState(state) === "pending",
    onScreen: state.deck.find((account) => isOnDeck(state, account) && !decided.has(account)),
    queue,
  };
}
