/**
 * A SellQuote as JSON: how the Jupiter API route hands quotes to the browser.
 * Bigints travel as decimal strings.
 */
import type { SellQuote } from "@/engine";

export type SellQuoteJson = Omit<SellQuote, "inAmount" | "outLamports" | "minOutLamports"> & {
  inAmount: string;
  outLamports: string;
  minOutLamports: string;
};

export function quoteToJson(quote: SellQuote): SellQuoteJson {
  return {
    ...quote,
    inAmount: quote.inAmount.toString(),
    outLamports: quote.outLamports.toString(),
    minOutLamports: quote.minOutLamports.toString(),
  };
}

export function quoteFromJson(json: SellQuoteJson): SellQuote {
  return {
    ...json,
    inAmount: BigInt(json.inAmount),
    outLamports: BigInt(json.outLamports),
    minOutLamports: BigInt(json.minOutLamports),
  };
}
