"use client";

import { useEffect, useState } from "react";
import { cardsToConfirm, confirmCard, type Card, type CleanupView, type SwapQuoter } from "@/engine";

/** How many cards past the one on screen get their quote fetched early. */
export const QUOTE_AHEAD = 3;

/**
 * The view's cards, each replaced by its final version as its Jupiter quote arrives.
 * Quotes are fetched one at a time in card order, for the card on screen and a few ahead,
 * so the first card never waits for every quote. A quote that can't be fetched leaves the card
 * Provisional and is not retried until the view changes.
 *
 * `onScreen` is the index of the card in front of the user; by default it is the first card
 * still waiting for its quote, which walks through the whole list in order.
 */
export function useConfirmedCards(
  view: CleanupView | undefined,
  { owner, quoter, onScreen }: { owner: string; quoter: SwapQuoter; onScreen?: number },
): { cards: Card[]; failed: ReadonlySet<string> } {
  const [confirmed, setConfirmed] = useState<{ view?: CleanupView; cards: Map<string, Card>; failed: Set<string> }>({
    cards: new Map(),
    failed: new Set(),
  });
  const current = confirmed.view === view ? confirmed : { view, cards: new Map<string, Card>(), failed: new Set<string>() };
  const cards = (view?.cards ?? []).map((card) => current.cards.get(card.account) ?? card);
  const waiting = cards.filter((card) => card.category?.provisional && !current.failed.has(card.account));
  const position = onScreen ?? cards.findIndex((card) => waiting.includes(card));
  const next = view && position >= 0
    ? cardsToConfirm(cards, { onScreen: position, ahead: QUOTE_AHEAD }).find((card) => !current.failed.has(card.account))
    : undefined;

  useEffect(() => {
    if (!view || !next) return;
    let cancelled = false;
    confirmCard({ owner, card: next, quoter, solUsd: view.solUsd }).then(
      (card) => {
        if (cancelled) return;
        setConfirmed((state) => {
          const base = state.view === view ? state : { view, cards: new Map<string, Card>(), failed: new Set<string>() };
          return { ...base, cards: new Map(base.cards).set(card.account, card) };
        });
      },
      (error: unknown) => {
        if (cancelled) return;
        console.warn(`No sale price for ${next.mint}:`, error instanceof Error ? error.message : error);
        setConfirmed((state) => {
          const base = state.view === view ? state : { view, cards: new Map<string, Card>(), failed: new Set<string>() };
          return { ...base, failed: new Set(base.failed).add(next.account) };
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [view, next, owner, quoter]);

  return { cards, failed: current.failed };
}
