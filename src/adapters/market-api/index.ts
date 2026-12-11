/**
 * Market data for the browser: implements the MarketData port by calling Dustwipe's own
 * /api/coingecko routes. The Coingecko key stays on the server; nothing here ever sees it.
 */
import { RateLimitedError, type Address, type Holder, type MarketData, type Pool, type TokenInfo, type TokenPrice, type Trade } from "@/engine";

/** Mints per request to our own routes (the server splits further to Coingecko's batch limits). */
const MINTS_PER_REQUEST = 100;

export class MarketDataUnavailableError extends Error {}

export function createMarketApi(baseUrl = ""): MarketData {
  async function get<T>(path: string): Promise<T> {
    const response = await fetch(`${baseUrl}/api/coingecko${path}`);
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      if (response.status === 429) throw new RateLimitedError(body?.error ?? "Market data is busy right now");
      throw new MarketDataUnavailableError(body?.error ?? `Market data request failed (${response.status})`);
    }
    return (await response.json()) as T;
  }

  async function batched<T>(path: string, mints: Address[]): Promise<Record<Address, T>> {
    const unique = [...new Set(mints)];
    const parts: Record<Address, T>[] = [];
    for (let i = 0; i < unique.length; i += MINTS_PER_REQUEST) {
      const batch = unique.slice(i, i + MINTS_PER_REQUEST);
      parts.push(await get<Record<Address, T>>(`${path}?mints=${batch.join(",")}`));
    }
    return Object.assign({}, ...parts);
  }

  return {
    getTokenPrices: (mints) => (mints.length ? batched<TokenPrice | null>("/prices", mints) : Promise.resolve({})),
    getTopPools: (mints) => (mints.length ? batched<Pool | null>("/pools", mints) : Promise.resolve({})),
    getTokenInfo: (mint) => get<TokenInfo | null>(`/tokens/${mint}/info`),
    getRecentTrades: (mint) => get<Trade[]>(`/tokens/${mint}/trades`),
    getTopHolders: (mint) => get<Holder[]>(`/tokens/${mint}/holders`),
    getSolUsdPrice: async () => (await get<{ usd: number }>("/sol-usd")).usd,
  };
}
