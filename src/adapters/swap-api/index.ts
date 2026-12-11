/**
 * Sell quotes for the browser: implements the SwapQuoter port by calling Dustwipe's own
 * /api/jupiter/sell-quote route. Waits and retries when Jupiter is rate limiting. A fresh quote
 * (for a transaction about to be signed) skips the route's cache.
 */
import { RateLimitedError, type SwapQuoter } from "@/engine";
import { quoteFromJson, type SellQuoteJson } from "@/adapters/jupiter/wire";

const MAX_ATTEMPTS = 4;
const MAX_WAIT_SECONDS = 10;

export class QuoteUnavailableError extends Error {}

export function createSwapApi(baseUrl = ""): SwapQuoter {
  return {
    async quoteSellAll({ owner, mint, amount, fresh }) {
      const query = new URLSearchParams({ owner, mint, amount: amount.toString(), ...(fresh && { fresh: "1" }) });
      for (let attempt = 1; ; attempt++) {
        const response = await fetch(`${baseUrl}/api/jupiter/sell-quote?${query}`);
        if (response.ok) {
          const { quote } = (await response.json()) as { quote: SellQuoteJson | null };
          return quote && quoteFromJson(quote);
        }
        // The route answers a rate limit with 429 and Retry-After, like the market-data routes.
        const rateLimited = response.status === 429;
        const retryAfter = Number(response.headers.get("retry-after"));
        if (!rateLimited || !Number.isFinite(retryAfter) || attempt >= MAX_ATTEMPTS) {
          const body = (await response.json().catch(() => null)) as { error?: string } | null;
          if (rateLimited) throw new RateLimitedError(body?.error ?? "Sale prices are busy");
          throw new QuoteUnavailableError(body?.error ?? `Sale price request failed (${response.status})`);
        }
        await new Promise((resolve) => setTimeout(resolve, Math.min(retryAfter, MAX_WAIT_SECONDS) * 1000));
      }
    },
  };
}
