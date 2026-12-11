"use client";

import { useState } from "react";
import { formatUsd, lamportsToUsd, type Card, type JunkPile } from "@/engine";
import { CATEGORY_BADGES, displaySymbol, formatSol } from "../holding-card";
import { GeckoTerminalCredit } from "../attribution";
import { ChevronIcon, PileIcon, SplitIcon } from "./icons";

/** "N tokens · X dead · Y scam · Burn all +Z SOL" */
export function junkPileSummary(pile: JunkPile): string {
  return `${pile.accounts.length} tokens · ${pile.dead} dead · ${pile.scam} scam · Burn all +${formatSol(pile.burnTotalLamports)} SOL`;
}

/**
 * The face of the Junk pile: every Scam and zero-value Dead holding in one card. Tapping the
 * summary shows what is in it; "Review one by one" splits it into individual cards.
 */
export function JunkPileCard({
  pile,
  cards,
  solUsd,
  onReview,
}: {
  pile: JunkPile;
  cards: readonly Card[];
  solUsd: number;
  onReview?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const inPile = pile.accounts.map((account) => cards.find((card) => card.account === account)).filter((card) => card !== undefined);
  return (
    <div className="flex h-full flex-col gap-3 rounded-3xl border border-white/10 bg-surface p-5 shadow-xl shadow-black/40">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span aria-hidden className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-background text-orange-300">
            <PileIcon className="h-6 w-6" />
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-xl font-semibold">Junk pile</h2>
            <p className="truncate text-sm text-muted">Scam airdrops and tokens nobody can buy</p>
          </div>
        </div>
        <span className="shrink-0 rounded-full border border-orange-400/50 bg-orange-400/10 px-2.5 py-1 text-xs font-semibold uppercase tracking-wide text-orange-300">
          Junk
        </span>
      </div>

      <button
        type="button"
        aria-expanded={open}
        aria-controls="junk-pile-list"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-11 items-center justify-between gap-3 rounded-2xl bg-background/40 px-4 py-3 text-left hover:bg-white/5"
      >
        <span className="text-base leading-relaxed tabular-nums">{junkPileSummary(pile)}</span>
        <ChevronIcon className={`h-5 w-5 shrink-0 text-muted transition ${open ? "rotate-90" : ""}`} />
      </button>

      {open ? (
        <ul
          id="junk-pile-list"
          aria-label="Tokens in the Junk pile"
          onPointerDown={(event) => event.stopPropagation()}
          className="-mx-1 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-1"
        >
          {inPile.map((card) => {
            const badge = card.category && CATEGORY_BADGES[card.category.name];
            return (
              <li key={card.account} className="flex items-center justify-between gap-3 rounded-xl px-2 py-1.5 text-sm">
                <span className="min-w-0 truncate">
                  <span className="font-semibold">{displaySymbol(card)}</span>{" "}
                  <span className="text-muted tabular-nums">{card.balance}</span>
                </span>
                {badge && (
                  <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[0.7rem] font-semibold uppercase ${badge.className}`}>
                    {badge.label}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-base leading-relaxed text-muted">
          None of these can be sold. Burning them all closes their accounts and gives you back about{" "}
          {formatUsd(lamportsToUsd(pile.burnTotalLamports, solUsd))} in rent.
        </p>
      )}

      {onReview && (
        <button
          type="button"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={onReview}
          className="mt-auto flex min-h-11 items-center justify-center gap-2 rounded-full border border-zinc-600 px-4 text-sm font-semibold text-zinc-200 hover:bg-white/5"
        >
          <SplitIcon className="h-4 w-4" /> Review one by one
        </button>
      )}
      <p className={`text-xs text-muted ${onReview ? "" : "mt-auto"}`}>
        <GeckoTerminalCredit />
      </p>
    </div>
  );
}
