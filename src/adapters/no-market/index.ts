/**
 * A market data adapter that knows nothing. Real wallets use it until the
 * Coingecko adapter exists: every holding simply has no market data yet.
 */
import type { MarketData } from "@/engine";

export function createNoMarketData(): MarketData {
  return {
    async getTokenPrices(mints) {
      return Object.fromEntries(mints.map((mint) => [mint, null]));
    },
    async getTokenInfo() {
      return null;
    },
    async getTopPools(mints) {
      return Object.fromEntries(mints.map((mint) => [mint, null]));
    },
    async getRecentTrades() {
      return [];
    },
    async getSolUsdPrice() {
      return 0;
    },
  };
}
