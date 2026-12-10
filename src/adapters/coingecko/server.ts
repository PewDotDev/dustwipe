/**
 * Coingecko Pro API (onchain / GeckoTerminal data for Solana, plus SOL→USD).
 * Server-only: the API key is read from COINGECKO_API_KEY here and never leaves the server.
 * The browser reaches these functions only through the /api/coingecko routes.
 * Paths and response parsing live in ./client, shared with the demo recording script.
 */
import "server-only";
import { cacheLife } from "next/cache";
import { createCoingeckoClient } from "./client";

const BASE_URL = "https://pro-api.coingecko.com/api/v3";

/** Whether the server has a Coingecko key. */
export function hasApiKey(): boolean {
  return Boolean(process.env.COINGECKO_API_KEY);
}

/**
 * GET a Coingecko path, cached for 60 s. A 404 is a cacheable "no data" (null);
 * any other failure throws, so it is not cached.
 */
async function cachedGet(pathAndQuery: string): Promise<unknown> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 60, expire: 300 });

  const apiKey = process.env.COINGECKO_API_KEY;
  if (!apiKey) throw new Error("COINGECKO_API_KEY is not set on the server");
  const response = await fetch(`${BASE_URL}${pathAndQuery}`, {
    headers: { accept: "application/json", "x-cg-pro-api-key": apiKey },
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Coingecko responded ${response.status} for ${pathAndQuery.split("?")[0]}`);
  return response.json();
}

const client = createCoingeckoClient(cachedGet);

export const { getTokenPrices, getTopPools, getTokenInfo, getRecentTrades, getTopHolders, getSolUsdPrice } = client;
