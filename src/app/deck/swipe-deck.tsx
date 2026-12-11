"use client";

import { useEffect, useReducer, useState, type KeyboardEvent } from "react";
import { AnimatePresence, motion, useMotionValue, useTransform, type PanInfo } from "framer-motion";
import {
  formatUsd,
  lamportsToUsd,
  applyQueueEvent,
  describeProblem,
  removeOutcome,
  settleRemoves,
  startQueue,
  summariseQueue,
  whyNeverSold,
  type Card,
  type Chain,
  type CleanupView,
  type PriorityFees,
  type QueueSummary,
  type RemoveAction,
  type SwapQuoter,
} from "@/engine";
import { useConfirmedCards } from "../use-confirmed-cards";
import { HoldingCard, displaySymbol, formatSol } from "../holding-card";
import { CoingeckoCredit } from "../attribution";
import { ProblemNotice } from "../problem-notice";
import { KeepIcon, LockIcon, RemoveIcon, UndoIcon, WarningIcon } from "./icons";
import { ChangeHowSheet } from "./change-how-sheet";
import { ConfirmRemoveDialog } from "./confirm-remove-dialog";
import { JunkPileCard } from "./junk-pile-card";
import { ReviewScreen } from "../review/review-screen";

/** How long the "queued · Undo" toast stays. */
const TOAST_MS = 4000;
/** How far (px) or how fast (px/s) a drag must go to count as a swipe. */
const SWIPE_OFFSET = 110;
const SWIPE_VELOCITY = 600;

type Intent = "remove" | "keep";

let toastCount = 0;
/** A fresh id for each toast, so a new one restarts its timer. */
function nextToastId(): number {
  return ++toastCount;
}
interface Toast {
  id: number;
  text: string;
}

/**
 * The swipe deck: one card at a time, left = Remove, right = Keep, with buttons, arrow keys
 * (while the stack has focus) and undo. Swipes only build the Queue; nothing touches the chain.
 * Pass a new `key` when the view changes, so the Queue starts afresh.
 */
export function SwipeDeck({
  view,
  owner,
  quoter,
  chain,
  fees,
}: {
  view: CleanupView;
  owner: string;
  quoter: SwapQuoter;
  /** Simulates, signs and sends the approved transactions. */
  chain: Chain;
  fees: PriorityFees;
}) {
  const [queue, dispatch] = useReducer(applyQueueEvent, view, startQueue);
  const onScreenAccount = summariseQueue(queue, view.cards).onScreen;
  const onScreenIndex = onScreenAccount
    ? view.cards.findIndex((card) => card.account === onScreenAccount)
    : view.cards.length;
  const { cards: confirmedCards, failed: quoteFailures, retry: retryQuote } = useConfirmedCards(view, { owner, quoter, onScreen: onScreenIndex });
  // Removes settled for the review screen, by token account.
  const [settled, setSettled] = useState<ReadonlyMap<string, Card>>(new Map());
  const cards = confirmedCards.map((card) => (card.category?.provisional && settled.get(card.account)) || card);
  const summary = summariseQueue(queue, cards);
  const pile = summary.junkPileOnScreen ? view.junkPile : undefined;
  const top = pile ? undefined : cards[onScreenIndex];
  const next = pile ? cards[onScreenIndex] : cards[onScreenIndex + 1];

  const [direction, setDirection] = useState(0);
  const [toast, setToast] = useState<Toast | null>(null);
  const [changingHow, setChangingHow] = useState<Card | null>(null);
  const [confirming, setConfirming] = useState<Card | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [settling, setSettling] = useState(false);
  const [settleFailed, setSettleFailed] = useState(false);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast((current) => (current?.id === toast.id ? null : current)), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  function decide(intent: Intent, { confirmed = false } = {}) {
    if (pile) {
      setDirection(intent === "remove" ? -1 : 1);
      dispatch({ type: intent === "remove" ? "remove-junk-pile" : "split-junk-pile" });
      const count = pile.accounts.length;
      setToast({ id: nextToastId(), text: intent === "remove" ? `${count} tokens queued to burn` : `Split into ${count} cards` });
      return;
    }
    if (!top || (intent === "remove" && top.keepOnly)) return;
    // A stray swipe must not remove something worth keeping: ask first.
    if (intent === "remove" && top.category?.name === "worth-keeping" && !confirmed) {
      setConfirming(top);
      return;
    }
    setDirection(intent === "remove" ? -1 : 1);
    dispatch({ type: intent, account: top.account });
    setToast({ id: nextToastId(), text: toastText(top, intent) });
  }

  function changeHow(card: Card, action: RemoveAction) {
    setChangingHow(null);
    setDirection(-1);
    dispatch({ type: "change-how", account: card.account, action });
    const symbol = displaySymbol(card);
    setToast({ id: nextToastId(), text: `${symbol} queued to ${action === "sell" ? "sell" : "burn"}` });
  }

  /** Opens the review screen, first settling any Remove swiped before its quote arrived. */
  async function review() {
    setReviewing(true);
    setSettling(true);
    setSettleFailed(false);
    const result = await settleRemoves({ owner, state: queue, cards, quoter, solUsd: view.solUsd });
    setSettled((current) => {
      const next = new Map(current);
      for (const card of result.cards) if (!card.category?.provisional) next.set(card.account, card);
      return next;
    });
    setSettleFailed(result.failed.length > 0);
    setSettling(false);
  }

  function undo() {
    if (queue.swipes.length === 0) return;
    setDirection(0);
    dispatch({ type: "undo" });
    setToast(null);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget || changingHow || confirming) return;
    if (event.key === "ArrowLeft") decide("remove");
    else if (event.key === "ArrowRight") decide("keep");
    else if (event.key === "Backspace") undo();
    else return;
    event.preventDefault();
  }

  const canUndo = queue.swipes.length > 0;
  if (reviewing) {
    return (
      <ReviewScreen
        view={view}
        cards={cards}
        queue={queue}
        owner={owner}
        chain={chain}
        fees={fees}
        quoter={quoter}
        settling={settling}
        settleFailed={settleFailed}
        onRetrySettle={() => void review()}
        onChangeHow={(card, action) => dispatch({ type: "change-how", account: card.account, action })}
        onBack={() => setReviewing(false)}
      />
    );
  }
  return (
    <div className="flex flex-1 flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,26rem)_20rem] lg:items-start lg:justify-center lg:gap-10">
      <div className="flex flex-1 flex-col gap-4">
        <Progress summary={summary} solUsd={view.solUsd} />

        <div
          tabIndex={0}
          role="group"
          aria-roledescription="card stack"
          aria-label={
            pile
              ? `Junk pile of ${pile.accounts.length} tokens. Left arrow burns them all, right arrow reviews them one by one, Backspace undoes.`
              : top
                ? `${displaySymbol(top)}, card ${onScreenIndex + 1} of ${cards.length}. Left arrow removes, right arrow keeps, Backspace undoes.`
                : "All cards decided. Backspace undoes the last one."
          }
          onKeyDown={onKeyDown}
          className="relative min-h-[26rem] flex-1 rounded-3xl outline-none focus-visible:ring-2 focus-visible:ring-sky-400 focus-visible:ring-offset-4 focus-visible:ring-offset-background lg:h-[30rem] lg:flex-none"
        >
          {next && (
            <div aria-hidden inert className="absolute inset-0 translate-y-3 scale-95 opacity-60">
              <HoldingCard card={next} />
            </div>
          )}
          <AnimatePresence custom={direction} initial={false}>
            {pile ? (
              <Swipeable
                key="junk-pile"
                direction={direction}
                onSwipe={decide}
                removeStamp={
                  <Stamp tone="burn" align="end" label="BURN ALL" lines={[`+${formatSol(pile.burnTotalLamports)} SOL rent back`]} />
                }
                keepStamp={<Stamp tone="keep" label="ONE BY ONE" lines={["Review each token yourself"]} />}
              >
                <JunkPileCard pile={pile} cards={cards} solUsd={view.solUsd} onReview={() => decide("keep")} />
              </Swipeable>
            ) : top ? (
              <Swipeable
                key={top.account}
                direction={direction}
                onSwipe={decide}
                canRemove={!top.keepOnly}
                removeStamp={<RemoveStamp card={top} />}
                keepStamp={<Stamp tone="keep" label="KEEP" lines={["Left untouched in your wallet"]} />}
              >
                <HoldingCard
                  card={top}
                  onChangeHow={top.keepOnly ? undefined : () => setChangingHow(top)}
                  quoteFailed={quoteFailures.has(top.account)}
                />
              </Swipeable>
            ) : (
              <DoneCard key="done" summary={summary} solUsd={view.solUsd} onReview={() => void review()} />
            )}
          </AnimatePresence>
        </div>

        {top && !pile && quoteFailures.has(top.account) && (
          <ProblemNotice compact problem={describeProblem(quoteFailures.get(top.account))} onRetry={() => retryQuote(top.account)} />
        )}

        <div className="flex items-center justify-center gap-6">
          <button
            type="button"
            onClick={() => decide("remove")}
            disabled={pile ? false : !top || Boolean(top.keepOnly)}
            aria-label={pile ? "Burn every token in the Junk pile" : top ? `Remove ${displaySymbol(top)}` : "Remove"}
            className="flex h-16 w-16 items-center justify-center rounded-full border-2 border-orange-400/60 text-orange-300 transition hover:bg-orange-400/10 disabled:cursor-not-allowed disabled:border-zinc-700 disabled:text-zinc-600"
          >
            <RemoveIcon className="h-7 w-7" />
          </button>
          <button
            type="button"
            onClick={undo}
            disabled={!canUndo}
            aria-label="Undo last swipe"
            className="flex h-12 w-12 items-center justify-center rounded-full border border-zinc-600 text-zinc-300 transition hover:bg-white/5 disabled:cursor-not-allowed disabled:text-zinc-700"
          >
            <UndoIcon className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={() => decide("keep")}
            disabled={!pile && !top}
            aria-label={pile ? "Review the Junk pile one by one" : top ? `Keep ${displaySymbol(top)}` : "Keep"}
            className="flex h-16 w-16 items-center justify-center rounded-full border-2 border-zinc-400/60 text-zinc-200 transition hover:bg-white/5 disabled:cursor-not-allowed disabled:border-zinc-700 disabled:text-zinc-600"
          >
            <KeepIcon className="h-7 w-7" />
          </button>
        </div>
        <p className="text-center text-xs text-muted">Swipe left to remove, right to keep</p>
        {(top || pile) && summary.decided > 0 && (
          <button
            type="button"
            onClick={() => void review()}
            className="min-h-11 self-center rounded-full px-4 text-sm font-semibold text-sky-300 hover:bg-white/5 lg:hidden"
          >
            Review what you have so far
          </button>
        )}
      </div>

      <TotalsPanel view={view} cards={cards} summary={summary} onReview={() => void review()} />

      <AnimatePresence>
        {changingHow && (
          <ChangeHowSheet
            key="change-how"
            card={cards.find((card) => card.account === changingHow.account) ?? changingHow}
            solUsd={view.solUsd}
            onChoose={(action) => changeHow(changingHow, action)}
            onClose={() => setChangingHow(null)}
          />
        )}
        {confirming && (
          <ConfirmRemoveDialog
            key="confirm-remove"
            card={confirming}
            onCancel={() => setConfirming(null)}
            onConfirm={() => {
              setConfirming(null);
              decide("remove", { confirmed: true });
            }}
          />
        )}
      </AnimatePresence>

      <div className="pointer-events-none fixed inset-x-0 bottom-4 z-20 flex justify-center px-4" role="status">
        <AnimatePresence>
          {toast && (
            <motion.div
              key={toast.id}
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 16 }}
              className="pointer-events-auto flex items-center gap-3 rounded-full border border-white/10 bg-zinc-900 py-2 pl-4 pr-2 text-sm shadow-lg shadow-black/50"
            >
              <span>{toast.text}</span>
              <span aria-hidden className="text-muted">
                ·
              </span>
              <button
                type="button"
                onClick={undo}
                className="min-h-11 rounded-full px-3 font-semibold text-sky-300 hover:bg-white/5"
              >
                Undo
              </button>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

function toastText(card: Card, intent: Intent): string {
  const symbol = displaySymbol(card);
  if (intent === "keep") return `${symbol} kept`;
  const { action } = removeOutcome(card);
  if (action === "sell") return `${symbol} queued to sell`;
  if (action === "burn-and-reclaim") return `${symbol} queued to burn`;
  return `${symbol} queued to remove`;
}

const cardVariants = {
  enter: { opacity: 0, scale: 0.95, y: 12 },
  center: { opacity: 1, scale: 1, y: 0, x: 0 },
  exit: (direction: number) => ({
    x: direction * 560,
    rotate: direction * 20,
    opacity: 0,
    transition: { duration: 0.3 },
  }),
};

/** A draggable card: left past the threshold = Remove, right = Keep, with stamps that fade in. */
function Swipeable({
  direction,
  onSwipe,
  canRemove = true,
  removeStamp,
  keepStamp,
  children,
}: {
  direction: number;
  onSwipe: (intent: Intent) => void;
  canRemove?: boolean;
  removeStamp: React.ReactNode;
  keepStamp: React.ReactNode;
  children: React.ReactNode;
}) {
  const x = useMotionValue(0);
  const rotate = useTransform(x, [-240, 240], [-14, 14]);
  const removeOpacity = useTransform(x, [-SWIPE_OFFSET, -24], [1, 0]);
  const keepOpacity = useTransform(x, [24, SWIPE_OFFSET], [0, 1]);

  function onDragEnd(_: unknown, { offset, velocity }: PanInfo) {
    if (offset.x < -SWIPE_OFFSET || velocity.x < -SWIPE_VELOCITY) {
      if (canRemove) onSwipe("remove");
    } else if (offset.x > SWIPE_OFFSET || velocity.x > SWIPE_VELOCITY) {
      onSwipe("keep");
    }
  }

  return (
    <motion.div
      className="absolute inset-0 cursor-grab touch-pan-y active:cursor-grabbing"
      style={{ x, rotate }}
      custom={direction}
      variants={cardVariants}
      initial="enter"
      animate="center"
      exit="exit"
      drag="x"
      dragConstraints={{ left: 0, right: 0 }}
      dragElastic={0.9}
      onDragEnd={onDragEnd}
    >
      {children}
      <motion.div style={{ opacity: removeOpacity }} className="pointer-events-none absolute inset-x-4 top-24">
        {removeStamp}
      </motion.div>
      <motion.div style={{ opacity: keepOpacity }} className="pointer-events-none absolute left-4 top-24">
        {keepStamp}
      </motion.div>
    </motion.div>
  );
}

const STAMP_TONES = {
  sell: "border-sky-400 bg-sky-950/90 text-sky-200",
  burn: "border-orange-400 bg-orange-950/90 text-orange-200",
  scam: "border-pink-400 bg-pink-950/90 text-pink-200",
  keep: "border-zinc-400 bg-zinc-900/90 text-zinc-200",
} as const;

function Stamp({
  tone,
  label,
  lines,
  align = "start",
}: {
  tone: keyof typeof STAMP_TONES;
  label: string;
  lines: React.ReactNode[];
  align?: "start" | "end";
}) {
  return (
    <div
      className={`flex w-fit max-w-[15rem] flex-col gap-1 rounded-xl border-4 px-4 py-3 shadow-lg ${STAMP_TONES[tone]} ${
        align === "end" ? "ml-auto rotate-6" : "-rotate-6"
      }`}
    >
      <span className="font-heading text-2xl font-bold tracking-widest">{label}</span>
      {lines.map((line, i) => (
        <span key={i} className="text-sm font-medium">
          {line}
        </span>
      ))}
    </div>
  );
}

/** What letting go on the left will do, shown before the user lets go. */
function RemoveStamp({ card }: { card: Card }) {
  if (card.keepOnly) {
    return (
      <Stamp
        tone="keep"
        align="end"
        label="KEEP ONLY"
        lines={[
          <span key="lock" className="flex items-center gap-1.5">
            <LockIcon className="h-4 w-4" /> This one can&apos;t be removed
          </span>,
        ]}
      />
    );
  }
  const outcome = removeOutcome(card);
  const rentBack = `+${formatSol(outcome.action === "sell" ? card.rentLamports : outcome.backLamports)} SOL rent back`;
  const neverSold = whyNeverSold(card);
  if (neverSold?.forSafety) {
    return (
      <Stamp
        tone="scam"
        align="end"
        label="BURN · SCAM"
        lines={[
          <span key="warn" className="flex items-center gap-1.5">
            <WarningIcon className="h-4 w-4 shrink-0" /> Warning: this is a scam token
          </span>,
          neverSold.message.replace(/\.$/, ""),
          rentBack,
        ]}
      />
    );
  }
  if (outcome.action === "sell") {
    return (
      <Stamp
        tone="sell"
        align="end"
        label="SELL"
        lines={[`+${formatSol(outcome.backLamports - card.rentLamports)} SOL`, rentBack]}
      />
    );
  }
  if (outcome.action === "undecided") {
    return (
      <Stamp
        tone="keep"
        align="end"
        label="REMOVE"
        lines={["Checking sale price…", "Sell or burn is settled when the price arrives"]}
      />
    );
  }
  const lines: React.ReactNode[] = [rentBack];
  if (card.category?.name === "dust") lines.push("Selling would lose money: the fees cost more than it brings in");
  return <Stamp tone="burn" align="end" label="BURN" lines={lines} />;
}

function Progress({ summary, solUsd }: { summary: QueueSummary; solUsd: number }) {
  return (
    <header className="flex items-end justify-between gap-4">
      <p className="text-sm text-muted">
        <span className="font-heading text-2xl font-semibold text-foreground tabular-nums">{summary.decided}</span> of{" "}
        <span className="tabular-nums">{summary.total}</span>
      </p>
      <div className="text-right">
        <p className="text-sm text-muted">
          Back so far{" "}
          <span className="font-heading text-xl font-semibold text-foreground tabular-nums">
            +{formatSol(summary.backSoFarLamports)} SOL
          </span>
        </p>
        <p className="text-xs text-muted tabular-nums">
          ≈ {formatUsd(lamportsToUsd(summary.backSoFarLamports, solUsd))} ·{" "}
          <CoingeckoCredit />
        </p>
      </div>
    </header>
  );
}

function DoneCard({ summary, solUsd, onReview }: { summary: QueueSummary; solUsd: number; onReview: () => void }) {
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      className="absolute inset-0 flex flex-col items-center justify-center gap-3 rounded-3xl border border-dashed border-white/15 p-6 text-center"
    >
      <KeepIcon className="h-10 w-10 text-sky-300" />
      <h2 className="text-xl font-semibold">That&apos;s every card</h2>
      <p className="text-muted">
        You&apos;d get back about <span className="text-foreground tabular-nums">+{formatSol(summary.backSoFarLamports)} SOL</span>{" "}
        ({formatUsd(lamportsToUsd(summary.backSoFarLamports, solUsd))}). Nothing has happened in your wallet yet.
      </p>
      <button
        type="button"
        onClick={onReview}
        className="mt-2 min-h-12 rounded-full bg-sky-400 px-6 font-heading font-semibold text-background transition hover:bg-sky-300"
      >
        Review and approve
      </button>
    </motion.div>
  );
}

/** The running totals: beside the stack on desktop, hidden on phones (the header carries the essentials). */
function TotalsPanel({
  view,
  cards,
  summary,
  onReview,
}: {
  view: CleanupView;
  cards: Card[];
  summary: QueueSummary;
  onReview: () => void;
}) {
  const count = (action: string) => summary.queue.filter((item) => item.action === action);
  const sum = (items: QueueSummary["queue"]) => items.reduce((total, item) => total + item.backLamports, 0n);
  const sells = count("sell");
  const burns = count("burn-and-reclaim");
  const undecided = count("undecided");
  const keeps = count("keep");
  const emptyRent = view.emptyAccounts.reduce((total, { rentLamports }) => total + rentLamports, 0n);
  const cantRemove = cards.filter((card) => card.keepOnly).length;
  return (
    <aside aria-label="Running totals" className="hidden flex-col gap-4 rounded-3xl bg-surface p-5 lg:flex">
      <h2 className="text-lg font-semibold">Your queue</h2>
      <dl className="flex flex-col gap-2 text-sm">
        <Row label={`Sell ${sells.length}`} value={`+${formatSol(sum(sells))} SOL`} tone="text-sky-300" />
        <Row label={`Burn & reclaim ${burns.length}`} value={`+${formatSol(sum(burns))} SOL`} tone="text-orange-300" />
        {undecided.length > 0 && (
          <Row label={`Checking price ${undecided.length}`} value={`at least +${formatSol(sum(undecided))} SOL`} />
        )}
        <Row label={`Keep ${keeps.length + view.protectedTokens.length}`} value="" />
        {view.emptyAccounts.length > 0 && (
          <Row label={`Close ${view.emptyAccounts.length} empty accounts`} value={`+${formatSol(emptyRent)} SOL`} />
        )}
        {cantRemove > 0 && <Row label={`Can't remove ${cantRemove}`} value="" />}
      </dl>
      <p className="border-t border-white/10 pt-3 text-xs text-muted">
        Nothing happens in your wallet until you approve the whole queue at the end.
      </p>
      {summary.decided > 0 && (
        <button
          type="button"
          onClick={onReview}
          className="min-h-11 rounded-full border border-sky-400/60 px-4 text-sm font-semibold text-sky-300 hover:bg-sky-400/10"
        >
          Review
        </button>
      )}
    </aside>
  );
}

function Row({ label, value, tone = "text-foreground" }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted">{label}</dt>
      <dd className={`tabular-nums ${tone}`}>{value}</dd>
    </div>
  );
}

/** Placeholder cards while the wallet and market data load. */
export function DeckSkeleton() {
  return (
    <div aria-label="Loading your cards" className="flex flex-1 flex-col gap-4 lg:mx-auto lg:w-[26rem]">
      <div className="flex justify-between">
        <div className="h-8 w-16 animate-pulse rounded-lg bg-surface" />
        <div className="h-8 w-40 animate-pulse rounded-lg bg-surface" />
      </div>
      <div className="relative min-h-[26rem] flex-1 lg:h-[30rem] lg:flex-none">
        <div className="absolute inset-0 translate-y-3 scale-95 animate-pulse rounded-3xl bg-surface/60" />
        <div className="absolute inset-0 flex animate-pulse flex-col gap-4 rounded-3xl bg-surface p-5">
          <div className="flex items-center gap-3">
            <div className="h-11 w-11 rounded-full bg-white/5" />
            <div className="h-5 w-24 rounded bg-white/5" />
          </div>
          <div className="h-4 w-3/4 rounded bg-white/5" />
          <div className="h-4 w-1/2 rounded bg-white/5" />
        </div>
      </div>
      <div className="flex justify-center gap-6">
        <div className="h-16 w-16 animate-pulse rounded-full bg-surface" />
        <div className="h-12 w-12 animate-pulse rounded-full bg-surface" />
        <div className="h-16 w-16 animate-pulse rounded-full bg-surface" />
      </div>
    </div>
  );
}
