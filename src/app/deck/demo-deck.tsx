"use client";

import { useEffect, useState } from "react";
import { buildCards, type CleanupView, type SwapQuoter } from "@/engine";
import { DEMO_OWNER, createDemoAdapters, loadDemoFixtures, recordedAt } from "@/adapters/fixture";
import { createDemoChain, quietPriorityFees } from "@/adapters/fixture/chain";
import { DeckSkeleton, SwipeDeck } from "./swipe-deck";

/** Demo mode never signs: transactions are checked and "sent" without touching the chain. */
const demoChain = createDemoChain();

/**
 * The swipe deck over the synthetic demo wallet, with recorded market data and quotes.
 * The fixtures load only here, so pages outside demo mode never download them.
 */
export function DemoDeck() {
  const [demo, setDemo] = useState<{ view: CleanupView; quoter: SwapQuoter }>();

  useEffect(() => {
    let cancelled = false;
    void loadDemoFixtures().then(async (fixtures) => {
      const adapters = createDemoAdapters(fixtures);
      const view = await buildCards({
        owner: DEMO_OWNER,
        wallet: adapters.wallet,
        market: adapters.market,
        // Judged as of the recording, so the demo never goes stale.
        now: recordedAt(fixtures),
      });
      if (!cancelled) setDemo({ view, quoter: adapters.quoter });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!demo) return <DeckSkeleton />;
  return <SwipeDeck view={demo.view} owner={DEMO_OWNER} quoter={demo.quoter} chain={demoChain} fees={quietPriorityFees} />;
}
