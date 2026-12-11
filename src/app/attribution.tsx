/**
 * Data attribution, per Coingecko's attribution guide: text credits linked to the source, close to
 * the data they credit, with no logos and nothing implying partnership or endorsement. Jupiter's
 * sale prices are credited to Jupiter, never to Coingecko.
 */

const LINK = "underline underline-offset-2 hover:text-foreground";

/** Links inside a draggable card must not start a drag. */
const stopDrag = (event: { stopPropagation: () => void }) => event.stopPropagation();

/** For on-chain market data (prices, trading activity, token security): under each card and on review. */
export function GeckoTerminalCredit() {
  return (
    <a href="https://www.geckoterminal.com" target="_blank" rel="noreferrer" className={LINK} onPointerDown={stopDrag}>
      On-chain data provided by GeckoTerminal
    </a>
  );
}

/** For USD figures (SOL's price in USD): next to them. */
export function CoingeckoCredit() {
  return (
    <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer" className={LINK} onPointerDown={stopDrag}>
      Data provided by Coingecko
    </a>
  );
}

/** For a card's sale price, which comes from a Jupiter quote. */
export function JupiterCredit({ children = "Sale price from Jupiter" }: { children?: string }) {
  return (
    <a href="https://jup.ag" target="_blank" rel="noreferrer" className={LINK} onPointerDown={stopDrag}>
      {children}
    </a>
  );
}

/** Both data credits on one line, for screens that show market data and USD figures together. */
export function Attribution() {
  return (
    <p className="text-xs text-muted">
      <GeckoTerminalCredit />
      {" · "}
      <CoingeckoCredit />
    </p>
  );
}
