"use client";

import { useState } from "react";
import { AnimatePresence } from "framer-motion";
import {
  buildTransactions,
  reviewQueue,
  reviewTotals,
  type Card,
  type CleanupView,
  type QueueState,
  type ReviewItem,
} from "@/engine";
import { CATEGORY_BADGES, displaySymbol, formatSol, formatUsd } from "../holding-card";
import { Attribution } from "../attribution";
import { ChangeHowSheet, type HowChoice } from "../deck/change-how-sheet";
import { ChevronIcon, WarningIcon } from "../deck/icons";

/**
 * The review screen: every row of the plan, what the user gets back after network fees, and one
 * approve button. Any queued holding can be changed or taken out of the queue from here.
 * Removes swiped before their quote arrived show as "Checking sale price" until settled.
 */
export function ReviewScreen({
  view,
  cards,
  queue,
  owner,
  settling,
  settleFailed,
  onRetrySettle,
  onChangeHow,
  onBack,
}: {
  view: CleanupView;
  cards: Card[];
  queue: QueueState;
  owner: string;
  settling: boolean;
  settleFailed: boolean;
  onRetrySettle: () => void;
  onChangeHow: (card: Card, action: HowChoice | "keep") => void;
  onBack: () => void;
}) {
  const [editing, setEditing] = useState<Card | null>(null);
  const [approveNote, setApproveNote] = useState(false);
  const review = reviewQueue(queue, view, cards);
  // The transaction plan is mocked for now: packing and fees as the estimates assume.
  const plan = buildTransactions(owner, review);
  const totals = reviewTotals(review, plan, view.solUsd);
  const unsettled = review.unsettled.length;

  return (
    <section aria-labelledby="review-title" className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-5">
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="flex min-h-11 items-center gap-1 rounded-full pr-3 text-sm font-semibold text-sky-300 hover:bg-white/5"
        >
          <ChevronIcon className="h-4 w-4 rotate-180" /> Back to cards
        </button>
        <h2 id="review-title" className="text-lg font-semibold">
          Review
        </h2>
      </div>

      <div className="flex flex-col items-center gap-1 rounded-3xl bg-surface px-5 py-6 text-center">
        <p className="text-sm text-muted">You get back</p>
        <p className="font-heading text-4xl font-bold tabular-nums sm:text-5xl">
          +{formatSol(totals.youGetBackLamports)} SOL
        </p>
        <p className="text-sm text-muted tabular-nums">≈ {formatUsd(totals.youGetBackUsd)}</p>
        {unsettled > 0 && (
          <p className="mt-1 text-xs text-muted" aria-live="polite">
            Plus {unsettled} {unsettled === 1 ? "token" : "tokens"} still checking sale price
          </p>
        )}
      </div>

      <div className="flex flex-col divide-y divide-white/10 rounded-3xl bg-surface px-5">
        <ItemsRow
          label={`Sell ${review.sell.items.length}`}
          value={`+${formatSol(review.sell.backLamports)} SOL`}
          tone="text-sky-300"
          items={review.sell.items}
          onEdit={setEditing}
        />
        <ItemsRow
          label={`Burn & reclaim ${review.burnAndReclaim.items.length}`}
          value={`+${formatSol(review.burnAndReclaim.backLamports)} SOL`}
          tone="text-orange-300"
          items={review.burnAndReclaim.items}
          onEdit={setEditing}
        />
        {unsettled > 0 && (
          <ItemsRow
            label={`Checking sale price ${unsettled}`}
            value={settling ? "Checking…" : settleFailed ? "No price yet" : ""}
            items={review.unsettled}
            onEdit={setEditing}
          >
            {settleFailed && !settling && (
              <button
                type="button"
                onClick={onRetrySettle}
                className="min-h-11 self-start rounded-full px-3 text-sm font-semibold text-sky-300 hover:bg-white/5"
              >
                Try again
              </button>
            )}
          </ItemsRow>
        )}
        <Row
          label={`Close ${review.close.accounts.length} empty ${review.close.accounts.length === 1 ? "account" : "accounts"}`}
          value={`+${formatSol(review.close.backLamports)} SOL`}
        />
        <ItemsRow
          label={`Keep ${review.keep.count}`}
          value=""
          items={review.keep.cards.map((card) => ({ account: card.account, card, backLamports: 0n }))}
          onEdit={setEditing}
          note={view.protectedTokens.length > 0 ? `Includes ${view.protectedTokens.length} protected (SOL, stablecoins, staked SOL)` : undefined}
        />
        <ItemsRow
          label={`Can't remove ${review.cantRemove.count}`}
          value=""
          items={review.cantRemove.cards.map((card) => ({ account: card.account, card, backLamports: 0n }))}
        />
        <Row label="Network fees" value={`−${formatSol(totals.networkFeesLamports)} SOL`} />
      </div>

      {review.burnAndReclaim.items.length > 0 && (
        <p className="flex items-center gap-2 text-sm font-medium text-amber-300">
          <WarningIcon className="h-4 w-4 shrink-0" /> Burning can&apos;t be undone.
        </p>
      )}

      <div className="flex flex-col gap-2">
        <button
          type="button"
          disabled={!totals.canApprove}
          onClick={() => setApproveNote(true)}
          className="min-h-14 rounded-full bg-sky-400 px-6 font-heading text-lg font-semibold text-background transition hover:bg-sky-300 disabled:cursor-not-allowed disabled:bg-zinc-700 disabled:text-zinc-400"
        >
          Approve in wallet · {totals.transactions} {totals.transactions === 1 ? "transaction" : "transactions"}
        </button>
        <p className="text-center text-xs text-muted" aria-live="polite">
          {approveNote
            ? "Signing isn't connected yet. Nothing was sent."
            : unsettled > 0
              ? "Waiting for every sale price before you can approve."
              : "Your wallet asks you once. Nothing happens until you approve."}
        </p>
      </div>
      <Attribution />

      <AnimatePresence>
        {editing && (
          <ChangeHowSheet
            key="review-change-how"
            card={cards.find((card) => card.account === editing.account) ?? editing}
            solUsd={view.solUsd}
            onChoose={(action) => {
              setEditing(null);
              onChangeHow(editing, action);
            }}
            onKeep={
              review.keep.cards.some((card) => card.account === editing.account)
                ? undefined
                : () => {
                    setEditing(null);
                    onChangeHow(editing, "keep");
                  }
            }
            onClose={() => setEditing(null)}
          />
        )}
      </AnimatePresence>
    </section>
  );
}

function Row({ label, value, tone = "text-foreground" }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex min-h-12 items-center justify-between gap-3 py-2">
      <span className="text-muted">{label}</span>
      <span className={`tabular-nums ${tone}`}>{value}</span>
    </div>
  );
}

/** A row that opens to list its holdings; with `onEdit`, each one opens the change-how sheet. */
function ItemsRow({
  label,
  value,
  tone = "text-foreground",
  items,
  onEdit,
  note,
  children,
}: {
  label: string;
  value: string;
  tone?: string;
  items: ReviewItem[];
  onEdit?: (card: Card) => void;
  note?: string;
  children?: React.ReactNode;
}) {
  if (items.length === 0 && !note) return <Row label={label} value={value} tone={tone} />;
  return (
    <details className="group py-2">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-1 text-muted">
          {label}
          <ChevronIcon className="h-4 w-4 transition group-open:rotate-90" />
        </span>
        <span className={`tabular-nums ${tone}`}>{value}</span>
      </summary>
      <div className="flex flex-col gap-1 pb-2">
        {note && <p className="text-xs text-muted">{note}</p>}
        <ul className="flex flex-col gap-1">
          {items.map(({ account, card, backLamports }) => (
            <li key={account}>
              <ItemLine card={card} backLamports={backLamports} onEdit={onEdit && (() => onEdit(card))} />
            </li>
          ))}
        </ul>
        {children}
      </div>
    </details>
  );
}

function ItemLine({ card, backLamports, onEdit }: { card: Card; backLamports: bigint; onEdit?: () => void }) {
  const badge = card.category && CATEGORY_BADGES[card.category.name];
  const content = (
    <>
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate font-semibold">{displaySymbol(card)}</span>
        {badge && <span className="shrink-0 text-xs text-muted">{badge.label}</span>}
      </span>
      <span className="flex shrink-0 items-center gap-2 text-sm tabular-nums">
        {backLamports > 0n && <span>+{formatSol(backLamports)}</span>}
        {onEdit && <span className="text-xs font-semibold text-sky-300">Change</span>}
      </span>
    </>
  );
  if (!onEdit) {
    return <div className="flex min-h-11 items-center justify-between gap-3 rounded-xl px-3 text-sm">{content}</div>;
  }
  return (
    <button
      type="button"
      onClick={onEdit}
      aria-haspopup="dialog"
      aria-label={`Change ${displaySymbol(card)}${backLamports > 0n ? `, +${formatSol(backLamports)} SOL` : ""}`}
      className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl bg-background/40 px-3 text-left text-sm hover:bg-white/5"
    >
      {content}
    </button>
  );
}
