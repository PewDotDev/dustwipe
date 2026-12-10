"use client";

import { useEffect, useState } from "react";
import { buildCards, type CleanupView } from "@/engine";
import { DEMO_OWNER, createDemoAdapters } from "@/adapters/fixture";
import { DeckSkeleton, SwipeDeck } from "./swipe-deck";

const demo = createDemoAdapters();

/** The swipe deck over the synthetic demo wallet, with recorded market data and quotes. */
export function DemoDeck() {
  const [view, setView] = useState<CleanupView>();

  useEffect(() => {
    let cancelled = false;
    void buildCards({ owner: DEMO_OWNER, wallet: demo.wallet, market: demo.market }).then(
      (built) => !cancelled && setView(built),
    );
    return () => {
      cancelled = true;
    };
  }, []);

  if (!view) return <DeckSkeleton />;
  return <SwipeDeck view={view} owner={DEMO_OWNER} quoter={demo.quoter} />;
}
