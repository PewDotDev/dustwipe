import type { Card, CategoryName } from "@/engine";

/** Badge text and colour per Category (blue = sell, orange = burn, pink = scam, grey = keep). */
export const CATEGORY_BADGES: Record<CategoryName, { label: string; className: string }> = {
  scam: { label: "Scam airdrop", className: "border-pink-400/50 bg-pink-400/10 text-pink-300" },
  dead: { label: "Dead", className: "border-orange-400/50 bg-orange-400/10 text-orange-300" },
  dust: { label: "Dust", className: "border-orange-400/50 bg-orange-400/10 text-orange-300" },
  sellable: { label: "Live", className: "border-sky-400/50 bg-sky-400/10 text-sky-300" },
  "worth-keeping": { label: "Worth keeping", className: "border-zinc-400/50 bg-zinc-400/10 text-zinc-300" },
};

export function HoldingCard({ card }: { card: Card }) {
  const symbol = card.symbol === card.mint ? shortAddress(card.mint) : card.symbol;
  const name = card.name === card.mint ? "Unknown token" : card.name;
  const badge = card.category && CATEGORY_BADGES[card.category.name];
  return (
    <li className="rounded-2xl bg-surface p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate text-lg font-semibold">{symbol}</h2>
          <p className="truncate text-sm text-muted">{name}</p>
        </div>
        {badge && (
          <span
            className={`shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium uppercase tracking-wide ${badge.className}`}
          >
            {badge.label}
            {card.category?.provisional && <span className="sr-only"> (not final yet)</span>}
          </span>
        )}
        {card.keepOnly && (
          <span className="shrink-0 rounded-full border border-zinc-500/40 px-2 py-0.5 text-xs font-medium uppercase tracking-wide">
            Keep only
          </span>
        )}
      </div>
      <p className="mt-2 tabular-nums">
        {card.balance} {symbol}
      </p>
      <p className="mt-2 text-sm text-muted">{card.reason}</p>
      {card.sale?.quote && (
        <p className="mt-2 text-sm tabular-nums">
          Sell +{formatSol(card.sale.sellTotalLamports)} SOL · Burn &amp; reclaim +{formatSol(card.sale.burnTotalLamports)} SOL
          <span className="text-muted"> (rent included)</span>
        </p>
      )}
      {card.market.priceSource === "jupiter" && (
        <p className="mt-2 text-xs text-muted">
          Price from{" "}
          <a href="https://jup.ag" target="_blank" rel="noreferrer" className="underline underline-offset-2">
            Jupiter
          </a>
        </p>
      )}
    </li>
  );
}

/** Lamports as SOL, to 4 decimal places; negative totals show as 0 gained. */
export function formatSol(lamports: bigint): string {
  return (Number(lamports > 0n ? lamports : 0n) / 1e9).toFixed(4);
}

export function shortAddress(address: string): string {
  return address.length > 10 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address;
}
