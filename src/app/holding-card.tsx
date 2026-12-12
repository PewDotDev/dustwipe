import { formatSol, formatSolApart, formatUsdApprox, removeOutcome, type Card, type CategoryName } from "@/engine";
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
  /** The sale price couldn't be fetched: drop "Checking sale price…" (the deck explains, with a retry). */
  quoteFailed?: boolean;
}) {
  const symbol = displaySymbol(card);
  const name = card.name === card.mint ? "Unknown token" : card.name;
  const badge = card.category && CATEGORY_BADGES[card.category.name];
  const checking = Boolean(card.category?.provisional);
  const glow = CATEGORY_GLOW[card.category?.name ?? "worth-keeping"];
  return (
    <CardFace>
      <div className="flex flex-1 flex-col items-center justify-center gap-2 pt-2 text-center">
        <div className="relative mb-1">
          <div aria-hidden className="absolute -inset-8 rounded-full blur-2xl" style={{ background: glow }} />
          <TokenAvatar card={card} symbol={symbol} size="lg" />
        </div>
        <h2 className="max-w-full truncate font-heading text-3xl font-bold">{symbol}</h2>
        <p className="-mt-1 max-w-full truncate text-sm text-muted">{name}</p>
        <div className="flex flex-wrap justify-center gap-2">
          {badge && (
            <span
              className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider ${badge.className}`}
            >
              {badge.label}
              {checking && <span className="sr-only"> (not final yet)</span>}
            </span>
          )}
          {card.keepOnly && (
            <span className="rounded-full border border-zinc-500/40 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-300">
              Keep only
            </span>
          )}
        </div>
        <p className="max-w-full truncate text-sm text-muted tabular-nums">
          {card.balance} {symbol}
          {card.sale?.quote && <> · {formatUsdApprox(card.sale.realSaleValueUsd)} if sold</>}
        </p>
      </div>
      <div className="flex flex-col gap-2 text-center">
        <p className="text-[15px] leading-snug text-zinc-300">
          {quoteFailed && card.reason.endsWith(CHECKING) ? card.reason.slice(0, -CHECKING.length).trim() : card.reason}
        </p>
        {checking && !quoteFailed && !card.reason.endsWith(CHECKING) && (
          <p className="flex items-center justify-center gap-2 text-sm text-muted" aria-live="polite">
            <span aria-hidden className="h-2 w-2 animate-pulse rounded-full bg-muted" />
            {CHECKING}
          </p>
        )}
        {card.sale?.quote && <SellOrBurn sale={card.sale} />}
        {onChangeHow && !card.keepOnly && <ActionLine card={card} onClick={onChangeHow} />}
        <p className="text-[11px] text-muted">
          <GeckoTerminalCredit />
          {card.sale?.quote && (
            <>
              {" · "}
              <JupiterCredit>{card.market.priceSource === "jupiter" ? "Price and sale price from Jupiter" : "Sale price from Jupiter"}</JupiterCredit>
            </>
          )}
        </p>
      </div>
    </CardFace>
  );
}

/** A soft glow behind the token logo, in its Category's colour. */
const CATEGORY_GLOW: Record<CategoryName, string> = {
  scam: "rgb(244 114 182 / 0.28)",
  dead: "rgb(251 146 60 / 0.22)",
  dust: "rgb(251 146 60 / 0.22)",
  sellable: "rgb(56 189 248 / 0.28)",
  "worth-keeping": "rgb(161 161 170 / 0.22)",
};

/** The card itself: a portrait card with a lit edge and an inner frame line, shared by every card in the deck. */
export function CardFace({ children, className = "" }: { children?: React.ReactNode; className?: string }) {
  return (
    <div
      className={`relative flex h-full flex-col gap-3 overflow-hidden rounded-[28px] bg-[linear-gradient(170deg,#1f2531,#12151c_70%)] px-6 pt-6 pb-5 shadow-[0_40px_80px_-30px_rgba(0,0,0,0.9),inset_0_1px_0_rgba(255,255,255,0.08)] ring-1 ring-white/10 ${className}`}
    >
      <div aria-hidden className="pointer-events-none absolute inset-2 rounded-[22px] border border-white/[0.06]" />
      {children}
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
      className="relative flex min-h-11 items-center justify-between gap-3 rounded-2xl bg-black/25 px-4 py-2 text-left ring-1 ring-white/5 hover:bg-white/5"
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

export function TokenAvatar({ card, symbol, size = "md" }: { card: Card; symbol: string; size?: "md" | "lg" }) {
  const box = size === "lg" ? "h-20 w-20 ring-4 ring-white/10 sm:h-24 sm:w-24" : "h-11 w-11";
  if (card.imageUrl) {
    // Token logos come from many hosts; a plain img avoids allow-listing each one.
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={card.imageUrl} alt="" className={`relative shrink-0 rounded-full bg-background object-cover ${box}`} />;
  }
  return (
    <span
      aria-hidden
      className={`relative flex shrink-0 items-center justify-center rounded-full bg-background font-semibold text-muted ${box} ${size === "lg" ? "text-2xl" : "text-sm"}`}
    >
      {symbol.replace(/[^\p{L}\p{N}]/gu, "").slice(0, 2).toUpperCase() || "?"}
    </span>
  );
}

export function displaySymbol(card: Card): string {
  return card.symbol === card.mint ? shortAddress(card.mint) : card.symbol;
}

export { formatSol } from "@/engine";

export function shortAddress(address: string): string {
  return address.length > 10 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address;
}

function SellOrBurn({ sale }: { sale: { sellTotalLamports: bigint; burnTotalLamports: bigint } }) {
  const [sell, burn] = formatSolApart([sale.sellTotalLamports, sale.burnTotalLamports]);
  return (
    <p className="text-xs text-muted tabular-nums">
      Sell +{sell} SOL · Burn &amp; reclaim +{burn} SOL (rent included)
    </p>
  );
}
