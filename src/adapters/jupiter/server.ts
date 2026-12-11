/**
 * Jupiter Swap V2 `/build` (ADR 0001): a quote and instructions for selling a whole holding to SOL.
 * Server-only: the optional JUPITER_API_KEY is read here and never leaves the server.
 * The browser reaches this only through the /api/jupiter/sell-quote route.
 * The request and how its answer reads live in ./build, shared with the demo recording script.
 */
import "server-only";
import { cacheLife } from "next/cache";
import type { Address } from "@/engine";
import type { SellQuoteJson } from "./wire";
import { readSellAllResponse, sellAllUrl } from "./build";

export { RATE_LIMITED } from "./build";

/**
 * Quote selling `amount` (base units) of `mint` from `owner`'s wallet for SOL, cached for about 20 s:
 * good enough to judge a card. Returns null when Jupiter has no route (a cacheable answer). Throws
 * on anything else, which is never cached: a rate limit throws an error whose message starts with
 * RATE_LIMITED.
 */
export async function getSellQuote(owner: Address, mint: Address, amount: string): Promise<SellQuoteJson | null> {
  "use cache";
  cacheLife({ stale: 20, revalidate: 20, expire: 60 });
  return getFreshSellQuote(owner, mint, amount);
}

/** The same, straight from Jupiter: for a Sell about to be signed, whose quote must be current. */
export async function getFreshSellQuote(owner: Address, mint: Address, amount: string): Promise<SellQuoteJson | null> {
  const apiKey = process.env.JUPITER_API_KEY;
  const response = await fetch(sellAllUrl(owner, mint, amount), {
    headers: { accept: "application/json", ...(apiKey && { "x-api-key": apiKey }) },
  });
  return readSellAllResponse(response, amount);
}
