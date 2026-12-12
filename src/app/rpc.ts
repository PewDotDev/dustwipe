/**
 * The RPC endpoint the browser uses: the app's own /api/rpc proxy, which forwards to SOLANA_RPC_URL
 * on the server (the public mainnet RPC refuses browsers, and a provider key must stay server-side).
 * web3.js needs an absolute URL; on the server, where nothing is fetched, a placeholder origin does.
 */
export function rpcEndpoint(): string {
  const origin = typeof window === "undefined" ? "http://localhost" : window.location.origin;
  return new URL("/api/rpc", origin).href;
}
