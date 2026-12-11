"use client";

import { useState } from "react";
import { formatUsd, lamportsToUsd, type Card, type JunkPile } from "@/engine";
import { CATEGORY_BADGES, CardFace, TokenAvatar, displaySymbol, formatSol } from "../holding-card";
import { GeckoTerminalCredit } from "../attribution";
import { ChevronIcon, SplitIcon } from "./icons";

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
    <CardFace>
      {!open && (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
          <div aria-hidden className="relative mb-2 flex h-24 w-48 items-center justify-center">
            <div className="absolute -inset-4 rounded-full bg-orange-400/15 blur-2xl" />
            {inPile.slice(0, 5).map((card, i, shown) => {
              const offset = i - (shown.length - 1) / 2;
              return (
                <div key={card.account} className="absolute" style={{ transform: `translateX(${offset * 30}px) rotate(${offset * 8}deg)` }}>
                  <TokenAvatar card={card} symbol={displaySymbol(card)} size="md" />
                </div>
              );
            })}
          </div>
          <h2 className="font-heading text-3xl font-bold">Junk pile</h2>
          <p className="-mt-1 text-sm text-muted">Scam airdrops and tokens nobody can buy</p>
          <span className="rounded-full border border-orange-400/50 bg-orange-400/10 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-orange-300">
            Junk
          </span>
        </div>
      )}

      <button
        type="button"
        aria-expanded={open}
        aria-controls="junk-pile-list"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => setOpen((value) => !value)}
        className="relative flex min-h-11 items-center justify-between gap-3 rounded-2xl bg-black/25 px-4 py-3 text-left ring-1 ring-white/5 hover:bg-white/5"
      >
        <span className="text-sm leading-relaxed tabular-nums">{junkPileSummary(pile)}</span>
        <ChevronIcon className={`h-5 w-5 shrink-0 text-muted transition ${open ? "rotate-90" : ""}`} />
      </button>

      {open ? (
        <ul
          id="junk-pile-list"
          aria-label="Tokens in the Junk pile"
          onPointerDown={(event) => event.stopPropagation()}
          className="relative -mx-1 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-1"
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
        <p className="text-center text-[15px] leading-snug text-zinc-300">
          None of these can be sold. Burning them all closes their accounts and gives you back about{" "}
          {formatUsd(lamportsToUsd(pile.burnTotalLamports, solUsd))} in rent.
        </p>
      )}

      {onReview && (
        <button
          type="button"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={onReview}
          className="relative flex min-h-11 items-center justify-center gap-2 rounded-full border border-zinc-600 px-4 text-sm font-semibold text-zinc-200 hover:bg-white/5"
        >
          <SplitIcon className="h-4 w-4" /> Review one by one
        </button>
      )}
      <p className="text-center text-[11px] text-muted">
        <GeckoTerminalCredit />
      </p>
    </CardFace>
  );
}
