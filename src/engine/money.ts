/** Money as the user reads it: one shared copy for the engine's reason lines and the screens. */

export const LAMPORTS_PER_SOL = 1_000_000_000;

/** Lamports in US dollars at this SOL price. */
export function lamportsToUsd(lamports: bigint, solUsd: number): number {
  return (Number(lamports) / LAMPORTS_PER_SOL) * solUsd;
}

/** "US$4.50", "US$75", "US$1,234.56". Negative amounts (nothing gained) show as US$0. */
export function formatUsd(usd: number): string {
  const cents = Math.max(0, Math.round(usd * 100));
  const fractionDigits = cents % 100 === 0 ? 0 : 2;
  return `US$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: fractionDigits, maximumFractionDigits: 2 })}`;
}
