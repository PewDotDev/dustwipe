"use client";

import { useEffect, useRef } from "react";
import { motion } from "framer-motion";
import { displaySymbol } from "../holding-card";
import { formatSolApart, formatUsdApprox, lamportsToUsd, removeOptions, whyNeverSold, type Card, type RemoveAction, type RemoveOption } from "@/engine";
import { WarningIcon } from "./icons";

const OPTION_TEXT: Record<RemoveAction, { label: string; detail: string; tone: string }> = {
  sell: {
    label: "Sell",
    detail: "Swap it all for SOL, then close its account.",
    tone: "border-sky-400/50 text-sky-200",
  },
  "burn-and-reclaim": {
    label: "Burn & reclaim",
    detail: "Destroy it, then close its account to get the rent back.",
    tone: "border-orange-400/50 text-orange-200",
  },
};

/**
 * The change-how bottom sheet: Sell and Burn & reclaim with their full totals (rent included),
 * the better one marked Recommended. Choosing one queues it. Sell never appears for Scam.
 * With `onKeep` (from the review screen) it also offers taking the holding out of the queue.
 */
export function ChangeHowSheet({
  card,
  solUsd,
  onChoose,
  onClose,
  onKeep,
}: {
  card: Card;
  solUsd: number;
  onChoose: (action: RemoveAction) => void;
  onClose: () => void;
  onKeep?: () => void;
}) {
  const options = removeOptions(card);
  const solTexts = formatSolApart(options.map((option) => ("pending" in option ? 0n : option.backLamports)));
  const neverSold = whyNeverSold(card);
  const symbol = displaySymbol(card);
  const first = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    first.current?.focus();
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-30 flex items-end justify-center lg:items-center">
      <motion.button
        type="button"
        aria-label="Close"
        tabIndex={-1}
        onClick={onClose}
        className="absolute inset-0 bg-black/60"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
      />
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-labelledby="change-how-title"
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ type: "spring", damping: 30, stiffness: 320 }}
        className="relative flex w-full max-w-md flex-col gap-4 rounded-t-3xl border border-white/10 bg-surface p-5 pb-8 shadow-2xl lg:rounded-3xl lg:pb-5"
      >
        <div aria-hidden className="mx-auto h-1 w-10 rounded-full bg-white/20 lg:hidden" />
        <h2 id="change-how-title" className="text-lg font-semibold">
          How to remove {symbol}
        </h2>
        <ul className="flex flex-col gap-3">
          {options.map((option, i) => (
            <li key={option.action}>
              <OptionButton
                ref={i === 0 ? first : undefined}
                option={option}
                solText={solTexts[i]}
                solUsd={solUsd}
                onChoose={() => onChoose(option.action)}
              />
            </li>
          ))}
        </ul>
        {neverSold?.forSafety && (
          <p className="flex items-center gap-2 text-sm text-pink-300">
            <WarningIcon className="h-4 w-4 shrink-0" /> {neverSold.message}
          </p>
        )}
        {neverSold && !neverSold.forSafety && <p className="text-sm text-muted">{neverSold.message}</p>}
        {!neverSold && !options.some((option) => option.action === "sell") && (
          <p className="text-sm text-muted">Nobody would buy this token, so it can only be burned.</p>
        )}
        {onKeep && (
          <button
            type="button"
            onClick={onKeep}
            className="flex min-h-11 w-full flex-col gap-1 rounded-2xl border border-zinc-500/50 bg-background/40 p-4 text-left transition hover:bg-white/5"
          >
            <span className="font-heading text-base font-semibold text-zinc-200">Keep it</span>
            <span className="text-xs text-muted">Take it out of the queue and leave it in your wallet.</span>
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          className="min-h-11 rounded-full border border-zinc-600 px-4 text-sm font-semibold text-zinc-200 hover:bg-white/5"
        >
          Cancel
        </button>
      </motion.div>
    </div>
  );
}

function OptionButton({
  option,
  solText,
  solUsd,
  onChoose,
  ref,
}: {
  option: RemoveOption;
  solText: string;
  solUsd: number;
  onChoose: () => void;
  ref?: React.Ref<HTMLButtonElement>;
}) {
  const text = OPTION_TEXT[option.action];
  const pending = "pending" in option;
  return (
    <button
      ref={ref}
      type="button"
      onClick={onChoose}
      disabled={pending}
      className={`flex min-h-11 w-full items-center justify-between gap-3 rounded-2xl border bg-background/40 p-4 text-left transition hover:bg-white/5 disabled:cursor-wait disabled:opacity-60 ${text.tone}`}
    >
      <span className="flex min-w-0 flex-col gap-1">
        <span className="flex flex-wrap items-center gap-2 font-heading text-base font-semibold">
          {text.label}
          {option.recommended && (
            <span className="rounded-full bg-white/10 px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-foreground">
              Recommended
            </span>
          )}
        </span>
        <span className="text-xs text-muted">{text.detail}</span>
      </span>
      <span className="shrink-0 text-right tabular-nums">
        {pending ? (
          <span className="text-sm text-muted">Checking sale price…</span>
        ) : (
          <>
            <span className="block font-semibold text-foreground">+{solText} SOL</span>
            <span className="block text-xs text-muted">{formatUsdApprox(lamportsToUsd(option.backLamports, solUsd))}</span>
            <span className="block text-xs text-muted">rent included</span>
          </>
        )}
      </span>
    </button>
  );
}
