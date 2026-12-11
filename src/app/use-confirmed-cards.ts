"use client";

import { useCallback, useEffect, useState } from "react";
import { cardsToConfirm, confirmCard, type Card, type CleanupView, type SwapQuoter } from "@/engine";

/** How many cards past the one on screen get their quote fetched early. */
export const QUOTE_AHEAD = 3;

interface Confirmed {
  view?: CleanupView;
  cards: Map<string, Card>;
  /** Quotes that couldn't be fetched, by token account, with the error. */
  failed: Map<string, unknown>;
}

const fresh = (view?: CleanupView): Confirmed => ({ view, cards: new Map(), failed: new Map() });

/**
 * The view's cards, each replaced by its final version as its Jupiter quote arrives.
 * Quotes are fetched one at a time in card order, for the card on screen and a few ahead,
 * so the first card never waits for every quote. A quote that can't be fetched leaves the card
 * Provisional and is not fetched again until `retry` is called for it or the view changes.
 *
 * `onScreen` is the index of the card in front of the user; by default it is the first card
 * still waiting for its quote, which walks through the whole list in order.
 */
export function useConfirmedCards(
  view: CleanupView | undefined,
  { owner, quoter, onScreen }: { owner: string; quoter: SwapQuoter; onScreen?: number },
): { cards: Card[]; failed: ReadonlyMap<string, unknown>; retry: (account: string) => void } {
  const [confirmed, setConfirmed] = useState<Confirmed>(() => fresh());
  const current = confirmed.view === view ? confirmed : fresh(view);
  const cards = (view?.cards ?? []).map((card) => current.cards.get(card.account) ?? card);
  const waiting = cards.filter((card) => card.category?.provisional && !current.failed.has(card.account));
  const position = onScreen ?? cards.findIndex((card) => waiting.includes(card));
  const next = view && position >= 0
    ? cardsToConfirm(cards, { onScreen: position, ahead: QUOTE_AHEAD }).find((card) => !current.failed.has(card.account))
    : undefined;

  useEffect(() => {
    if (!view || !next) return;
    let cancelled = false;
    const update = (change: (state: Confirmed) => Confirmed) =>
      setConfirmed((state) => change(state.view === view ? state : fresh(view)));
    confirmCard({ owner, card: next, quoter, solUsd: view.solUsd }).then(
      (card) => !cancelled && update((base) => ({ ...base, cards: new Map(base.cards).set(card.account, card) })),
      (error: unknown) => {
        if (cancelled) return;
        console.warn(`No sale price for ${next.mint}:`, error instanceof Error ? error.message : error);
        update((base) => ({ ...base, failed: new Map(base.failed).set(next.account, error) }));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [view, next, owner, quoter]);

  const retry = useCallback(
    (account: string) =>
      setConfirmed((state) => {
        if (!state.failed.has(account)) return state;
        const failed = new Map(state.failed);
        failed.delete(account);
        return { ...state, failed };
      }),
    [],
  );

  return { cards, failed: current.failed, retry };
}
