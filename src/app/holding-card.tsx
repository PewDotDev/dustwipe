import { removeOutcome, type Card, type CategoryName } from "@/engine";
import { ChevronIcon } from "./deck/icons";
import { GeckoTerminalCredit, JupiterCredit } from "./attribution";

/** Badge text and colour per Category (blue = sell, orange = burn, pink = scam, grey = keep). */
export const CATEGORY_BADGES: Record<CategoryName, { label: string; className: string }> = {
  scam: { label: "Scam airdrop", className: "border-pink-400/50 bg-pink-400/10 text-pink-300" },
  dead: { label: "Dead", className: "border-orange-400/50 bg-orange-400/10 text-orange-300" },
  dust: { label: "Dust", className: "border-orange-400/50 bg-orange-400/10 text-orange-300" },
  sellable: { label: "Live", className: "border-sky-400/50 bg-sky-400/10 text-sky-300" },
  "worth-keeping": { label: "Worth keeping", className: "border-zinc-400/50 bg-zinc-400/10 text-zinc-300" },
};

const CHECKING = "Checking sale price…";

/**
 * The face of one card: token, Category badge, balance, reason line and what each Action returns.
 * With `onChangeHow`, the action line is a button that opens the change-how sheet.
 */
export function HoldingCard({
  card,
  onChangeHow,
  quoteFailed = false,
}: {
  card: Card;
  onChangeHow?: () => void;
  /** The sale price couldn't be fetched: say so instead of "Checking sale price…". */
  quoteFailed?: boolean;
}) {
  const symbol = displaySymbol(card);
  const name = card.name === card.mint ? "Unknown token" : card.name;
  const badge = card.category && CATEGORY_BADGES[card.category.name];
  const checking = Boolean(card.category?.provisional);
  return (
    <div className="flex h-full flex-col gap-3 rounded-3xl border border-white/10 bg-surface p-5 shadow-xl shadow-black/40">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <TokenAvatar card={card} symbol={symbol} />
          <div className="min-w-0">
            <h2 className="truncate text-xl font-semibold">{symbol}</h2>
            <p className="truncate text-sm text-muted">{name}</p>
          </div>
        </div>
        {badge && (
          <span
            className={`shrink-0 rounded-full border px-2.5 py-1 text-xs font-semibold uppercase tracking-wide ${badge.className}`}
          >
            {badge.label}
            {checking && <span className="sr-only"> (not final yet)</span>}
          </span>
        )}
        {card.keepOnly && (
          <span className="shrink-0 rounded-full border border-zinc-500/40 px-2.5 py-1 text-xs font-semibold uppercase tracking-wide text-zinc-300">
            Keep only
          </span>
        )}
      </div>
      <p className="text-lg tabular-nums">
        {card.balance} <span className="text-muted">{symbol}</span>
      </p>
      <p className="text-base leading-relaxed">
        {quoteFailed && card.reason.endsWith(CHECKING) ? card.reason.slice(0, -CHECKING.length).trim() : card.reason}
      </p>
      <div className="mt-auto flex flex-col gap-1 text-sm">
        {checking && quoteFailed && <p className="text-rose-200">Couldn&apos;t check the sale price yet.</p>}
        {checking && !quoteFailed && !card.reason.endsWith(CHECKING) && (
          <p className="flex items-center gap-2 text-muted" aria-live="polite">
            <span aria-hidden className="h-2 w-2 animate-pulse rounded-full bg-muted" />
            {CHECKING}
          </p>
        )}
        {card.sale?.quote && (
          <p className="tabular-nums">
            Sell +{formatSol(card.sale.sellTotalLamports)} SOL · Burn &amp; reclaim +
            {formatSol(card.sale.burnTotalLamports)} SOL
            <span className="text-muted"> (rent included)</span>
          </p>
        )}
        {card.sale?.quote && (
          <p className="text-xs text-muted tabular-nums">≈ {formatUsd(card.sale.realSaleValueUsd)} if sold</p>
        )}
        {onChangeHow && !card.keepOnly && <ActionLine card={card} onClick={onChangeHow} />}
        <p className="text-xs text-muted">
          <GeckoTerminalCredit />
          {card.sale?.quote && (
            <>
              {" · "}
              <JupiterCredit>{card.market.priceSource === "jupiter" ? "Price and sale price from Jupiter" : "Sale price from Jupiter"}</JupiterCredit>
            </>
          )}
        </p>
      </div>
    </div>
  );
}

/** What a Remove will do, as a button that opens the change-how sheet. */
function ActionLine({ card, onClick }: { card: Card; onClick: () => void }) {
  const { action, backLamports } = removeOutcome(card);
  const text =
    action === "sell"
      ? `Sell · +${formatSol(backLamports)} SOL`
      : action === "burn-and-reclaim"
        ? `Burn & reclaim · +${formatSol(backLamports)} SOL`
        : "Sell or burn, once the price is in";
  return (
    <button
      type="button"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={onClick}
      aria-haspopup="dialog"
      className="mt-1 flex min-h-11 items-center justify-between gap-3 rounded-2xl bg-background/40 px-4 py-2 text-left hover:bg-white/5"
    >
      <span className="flex flex-col">
        <span className="text-xs text-muted">If removed</span>
        <span className="font-semibold tabular-nums">{text}</span>
      </span>
      <span className="flex shrink-0 items-center gap-1 text-xs font-semibold text-sky-300">
        Change how <ChevronIcon className="h-4 w-4" />
      </span>
    </button>
  );
}

function TokenAvatar({ card, symbol }: { card: Card; symbol: string }) {
  if (card.imageUrl) {
    // Token logos come from many hosts; a plain img avoids allow-listing each one.
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={card.imageUrl} alt="" className="h-11 w-11 shrink-0 rounded-full bg-background object-cover" />;
  }
  return (
    <span
      aria-hidden
      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-background text-sm font-semibold text-muted"
    >
      {symbol.replace(/[^\p{L}\p{N}]/gu, "").slice(0, 2).toUpperCase() || "?"}
    </span>
  );
}

export function displaySymbol(card: Card): string {
  return card.symbol === card.mint ? shortAddress(card.mint) : card.symbol;
}

/** Lamports as SOL, to 4 decimal places; negative totals show as 0 gained. */
export function formatSol(lamports: bigint): string {
  return (Number(lamports > 0n ? lamports : 0n) / 1e9).toFixed(4);
}

export function lamportsToUsd(lamports: bigint, solUsd: number): number {
  return (Number(lamports > 0n ? lamports : 0n) / 1e9) * solUsd;
}

export function formatUsd(usd: number): string {
  return `US$${usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function shortAddress(address: string): string {
  return address.length > 10 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address;
}
