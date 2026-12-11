"use client";

import { useEffect, useState } from "react";
import { AnimatePresence } from "framer-motion";
import {
  reviewQueue,
  reviewTotals,
  type Card,
  type CleanupView,
  type PriorityFees,
  type QueueState,
  type Review,
  type ReviewItem,
  type SwapQuoter,
} from "@/engine";
import type { Chain } from "@/adapters/chain";
import {
  approveTransactions,
  prepareTransactions,
  refreshSells,
  withoutHoldings,
  type Dropped,
  type Prepared,
  type TransactionResult,
} from "./approve";
import { ResultsScreen } from "./results-screen";
import { CATEGORY_BADGES, displaySymbol, formatSol, formatUsd } from "../holding-card";
import { CoingeckoCredit, GeckoTerminalCredit, JupiterCredit } from "../attribution";
import { ChangeHowSheet, type HowChoice } from "../deck/change-how-sheet";
import { ChevronIcon, WarningIcon } from "../deck/icons";

type Preparing =
  | { status: "preparing"; key: string }
  | { status: "ready"; key: string; prepared: Prepared }
  | { status: "error"; key: string };

/**
 * The review screen: every row of the plan, what the user gets back after network fees, and one
 * approve button. Any queued holding can be changed or taken out of the queue from here.
 * Removes swiped before their quote arrived show as "Checking sale price" until settled.
 * Every transaction is simulated before the button is enabled; any that would fail are left out
 * and explained. After approving, the results screen takes over.
 */
export function ReviewScreen({
  view,
  cards,
  queue,
  owner,
  chain,
  fees,
  quoter,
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
  chain: Chain;
  fees: PriorityFees;
  quoter: SwapQuoter;
  settling: boolean;
  settleFailed: boolean;
  onRetrySettle: () => void;
  onChangeHow: (card: Card, action: HowChoice | "keep") => void;
  onBack: () => void;
}) {
  const [editing, setEditing] = useState<Card | null>(null);
  const review = reviewQueue(queue, view, cards);
  const key = planKey(review);
  const [preparing, setPreparing] = useState<Preparing>({ status: "preparing", key });
  const [attempt, setAttempt] = useState(0);
  const [approving, setApproving] = useState(false);
  const [results, setResults] = useState<{ results: TransactionResult[]; dropped: Dropped[] } | null>(null);

  // Build and simulate whenever what's queued changes (debounced, as edits come in bursts).
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      setPreparing({ status: "preparing", key });
      prepareTransactions({ owner, review, fees, quoter, chain }).then(
        (prepared) => !cancelled && setPreparing({ status: "ready", key, prepared }),
        (error: unknown) => {
          console.error(error);
          if (!cancelled) setPreparing({ status: "error", key });
        },
      );
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // `review` is rebuilt every render; `key` says when it really changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, owner, fees, quoter, chain, attempt]);

  const current = preparing.key === key ? preparing : { status: "preparing" as const, key };
  const prepared = current.status === "ready" ? current.prepared : undefined;
  const droppedAccounts = new Set(prepared?.dropped.flatMap((d) => d.accounts) ?? []);
  const sendable = withoutHoldings(review, droppedAccounts);
  const totals = reviewTotals(sendable, prepared?.plan ?? { transactions: [], leftOut: [] }, view.solUsd);
  const unsettled = review.unsettled.length;
  const canApprove = totals.canApprove && !approving;
  const prompts = chain.promptsFor(prepared?.plan.transactions.length ?? 0);
  const symbolOf = (account: string) => {
    const card = cards.find((c) => c.account === account);
    return card ? displaySymbol(card) : "Empty account";
  };

  async function approve() {
    if (!prepared) return;
    setApproving(true);
    try {
      // Sale prices go stale within seconds: quote and check the Sells again right before signing.
      const fresh = await refreshSells({ prepared, owner, review, fees, quoter, chain });
      setResults({ results: await approveTransactions({ owner, plan: fresh.plan, chain }), dropped: fresh.dropped });
    } catch (error) {
      console.error(error);
      setPreparing({ status: "error", key });
    } finally {
      setApproving(false);
    }
  }

  if (results) {
    return (
      <ResultsScreen
        owner={owner}
        review={review}
        results={results.results}
        dropped={results.dropped}
        chain={chain}
        fees={fees}
        quoter={quoter}
        symbolOf={symbolOf}
      />
    );
  }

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
        <p className="text-xs text-muted">
          <CoingeckoCredit />
        </p>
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
        <Row
          label="Network fees"
          value={prepared ? `−${formatSol(totals.networkFeesLamports)} SOL` : current.status === "error" ? "—" : "Checking…"}
        />
      </div>

      {review.burnAndReclaim.items.length > 0 && (
        <p className="flex items-center gap-2 text-sm font-medium text-amber-300">
          <WarningIcon className="h-4 w-4 shrink-0" /> Burning can&apos;t be undone.
        </p>
      )}

      {prepared && prepared.dropped.length > 0 && (
        <div className="flex flex-col gap-2 rounded-3xl border border-amber-400/30 bg-amber-400/5 px-5 py-4 text-sm">
          <p className="font-semibold text-amber-300">Left out</p>
          <ul className="flex flex-col gap-2">
            {prepared.dropped.map(({ accounts, reason }) => (
              <li key={accounts.join()}>
                <span className="font-semibold">{accounts.map(symbolOf).join(", ")}</span>
                <span className="text-muted">: {reason}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-col gap-2">
        <button
          type="button"
          disabled={!canApprove}
          onClick={() => void approve()}
          className="min-h-14 rounded-full bg-sky-400 px-6 font-heading text-lg font-semibold text-background transition hover:bg-sky-300 disabled:cursor-not-allowed disabled:bg-zinc-700 disabled:text-zinc-400"
        >
          {approving
            ? chain.demo
              ? "Pretending to sign…"
              : "Waiting for your wallet…"
            : `Approve in wallet · ${totals.transactions} ${totals.transactions === 1 ? "transaction" : "transactions"}`}
        </button>
        <p className="text-center text-xs text-muted" aria-live="polite">
          {unsettled > 0
            ? "Waiting for every sale price before you can approve."
            : current.status === "error"
              ? "Couldn't check the transactions with the network."
              : !prepared
                ? "Checking every transaction with the network first…"
                : prompts > 1
                  ? `Your wallet will ask you ${prompts} times, once for each transaction.`
                  : chain.demo
                    ? "Demo: nothing is signed or sent. Approving shows what would happen."
                    : "Your wallet asks you once. Nothing happens until you approve."}
        </p>
        {current.status === "error" && (
          <button
            type="button"
            onClick={() => setAttempt((n) => n + 1)}
            className="min-h-11 self-center rounded-full px-4 text-sm font-semibold text-sky-300 hover:bg-white/5"
          >
            Try again
          </button>
        )}
      </div>
      <p className="text-xs text-muted">
        <GeckoTerminalCredit /> · <JupiterCredit>Sale prices from Jupiter</JupiterCredit>
      </p>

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

/** What the plan depends on: which holdings go which way (balances and rent come with them). */
function planKey(review: Review): string {
  const accounts = (items: { account: string }[]) => items.map((item) => item.account).join(",");
  return [accounts(review.sell.items), accounts(review.burnAndReclaim.items), accounts(review.close.accounts)].join("|");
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
  // `children` (such as a Try again button) stay visible below the row, not folded away with its items.
  return (
    <div className="flex flex-col py-2">
      <details className="group">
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
        </div>
      </details>
      {children}
    </div>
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
