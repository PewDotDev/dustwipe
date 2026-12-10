/** Data attribution, shown wherever market data is shown. */
export function Attribution() {
  return (
    <p className="text-xs text-muted">
      <a href="https://www.geckoterminal.com" target="_blank" rel="noreferrer" className="underline underline-offset-2">
        On-chain data provided by GeckoTerminal
      </a>
      {" · "}
      <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer" className="underline underline-offset-2">
        Data provided by Coingecko
      </a>
    </p>
  );
}
