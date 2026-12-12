import { describe, expect, it } from "vitest";
import { createCoingeckoClient, type CoingeckoGet } from "./client";

const KI = "kiGenopAScF8VF31Zbtx2Hg8qA5ArGqvnVtXb83sotc";

/** 51 trades in the last 30 days, newest in the middle (Coingecko's order isn't relied on). */
const trades = Array.from({ length: 51 }, (_, i) => ({
  type: "trade",
  attributes: { block_timestamp: new Date(Date.UTC(2026, 11, 1 + (i % 11), i % 24)).toISOString(), volume_in_usd: String(i) },
}));

/**
 * Coingecko's trades endpoint as observed on 2026-12-12: for a quiet token, a `per_page`
 * smaller than the trades in the window makes it time out (408 after ~25 s); without
 * `per_page` (or with one that covers them all) it answers in under a second.
 */
const coingecko: CoingeckoGet = async (pathAndQuery) => {
  const url = new URL(pathAndQuery, "https://pro-api.coingecko.com");
  const perPage = url.searchParams.get("per_page");
  if (perPage !== null && Number(perPage) < trades.length) {
    throw new Error(`Coingecko responded 408 for ${url.pathname}`);
  }
  return { data: trades };
};

describe("recent trades from Coingecko", () => {
  it("gets a quiet token's most recent trade without asking for a page Coingecko times out on", async () => {
    const [latest, ...rest] = await createCoingeckoClient(coingecko).getRecentTrades(KI);

    expect(latest.at).toBe("2026-12-11T21:00:00.000Z");
    expect(rest).toEqual([]);
  });
});
