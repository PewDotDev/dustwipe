import type { Card } from "@/engine";

export function HoldingCard({ card }: { card: Card }) {
  const symbol = card.symbol === card.mint ? shortAddress(card.mint) : card.symbol;
  const name = card.name === card.mint ? "Unknown token" : card.name;
  return (
    <li className="rounded-2xl bg-surface p-4">
      <h2 className="truncate text-lg font-semibold">{symbol}</h2>
      <p className="truncate text-sm text-muted">{name}</p>
      <p className="mt-2 tabular-nums">
        {card.balance} {symbol}
      </p>
      {card.keepOnly && (
        <p className="mt-2 text-sm text-muted">
          <span className="mr-2 rounded-full border border-zinc-500/40 px-2 py-0.5 text-xs font-medium uppercase tracking-wide">
            Keep only
          </span>
          {card.keepOnly.message}
        </p>
      )}
    </li>
  );
}

export function shortAddress(address: string): string {
  return address.length > 10 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address;
}
