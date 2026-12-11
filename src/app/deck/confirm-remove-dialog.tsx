"use client";

import { useEffect, useRef } from "react";
import { motion } from "framer-motion";
import { formatUsd, type Card } from "@/engine";
import { displaySymbol } from "../holding-card";
import { WarningIcon } from "./icons";

/** Asked before a Worth keeping holding is removed, so a stray swipe can't remove it. */
export function ConfirmRemoveDialog({
  card,
  onConfirm,
  onCancel,
}: {
  card: Card;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const keepButton = useRef<HTMLButtonElement>(null);
  const symbol = displaySymbol(card);
  const value = card.sale?.realSaleValueUsd ?? card.market.marketValueUsd;

  useEffect(() => {
    keepButton.current?.focus();
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center p-4">
      <motion.div
        aria-hidden
        onClick={onCancel}
        className="absolute inset-0 bg-black/60"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
      />
      <motion.div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-remove-title"
        aria-describedby="confirm-remove-text"
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.95 }}
        className="relative flex w-full max-w-sm flex-col gap-4 rounded-3xl border border-white/10 bg-surface p-5 shadow-2xl"
      >
        <h2 id="confirm-remove-title" className="flex items-center gap-2 text-lg font-semibold">
          <WarningIcon className="h-5 w-5 shrink-0 text-orange-300" /> Remove {symbol}?
        </h2>
        <p id="confirm-remove-text" className="text-muted">
          This one is worth keeping: it would sell for about {formatUsd(value)}. Remove it only if you want the SOL.
        </p>
        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          <button
            ref={keepButton}
            type="button"
            onClick={onCancel}
            className="min-h-11 flex-1 rounded-full bg-zinc-200 px-4 text-sm font-semibold text-zinc-900 hover:bg-white"
          >
            Keep it
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="min-h-11 flex-1 rounded-full border border-orange-400/60 px-4 text-sm font-semibold text-orange-200 hover:bg-orange-400/10"
          >
            Remove anyway
          </button>
        </div>
      </motion.div>
    </div>
  );
}
