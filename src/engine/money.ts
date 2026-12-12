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

/**
 * A dollar figure shown next to a SOL amount: "≈ US$4.50", or "under US$0.01" when it is above
 * zero but would round to US$0, so a token worth a fraction of a cent doesn't read as worthless.
 */
export function formatUsdApprox(usd: number): string {
  return usd > 0 && usd < 0.005 ? "under US$0.01" : `≈ ${formatUsd(usd)}`;
}

const SOL_DECIMALS = 4;

/** Lamports as SOL, to 4 decimal places (more when asked); negative totals show as 0 gained. */
export function formatSol(lamports: bigint, decimals = SOL_DECIMALS): string {
  return (Number(lamports > 0n ? lamports : 0n) / LAMPORTS_PER_SOL).toFixed(decimals);
}

/**
 * SOL amounts shown side by side: 4 decimal places, or as many more (up to 9) as it takes for
 * different amounts to read differently, so "Burning gets you more back" is visible in the numbers.
 */
export function formatSolApart(amounts: readonly bigint[]): string[] {
  const shown = (lamports: bigint) => (lamports > 0n ? lamports : 0n);
  for (let decimals = SOL_DECIMALS; decimals < 9; decimals++) {
    const texts = amounts.map((lamports) => formatSol(lamports, decimals));
    const clash = amounts.some((a, i) =>
      amounts.some((b, j) => j > i && shown(a) !== shown(b) && texts[i] === texts[j]),
    );
    if (!clash) return texts;
  }
  return amounts.map((lamports) => formatSol(lamports, 9));
}
