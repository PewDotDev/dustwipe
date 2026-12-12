/**
 * Forwards the browser's Solana JSON-RPC calls from the server to the real RPC (`SOLANA_RPC_URL`).
 *
 * Why: the public mainnet RPC refuses any request carrying a browser user agent (HTTP 403), and a
 * provider URL usually carries an API key that must not reach the client. Only the call itself
 * goes upstream (no user agent, origin or cookies), and only the methods Dustwipe uses, so the
 * upstream key can't be borrowed for anything else. Upstream status and body are passed through
 * unchanged, so a 403 or 429 reads as such in the browser.
 */

/** The public mainnet RPC: fine from a server, refuses browsers. Rate-limits quickly. */
export const PUBLIC_MAINNET_RPC = "https://api.mainnet-beta.solana.com";

/** The JSON-RPC methods the app (wallet reader, chain, wallet adapter) calls. */
const ALLOWED_METHODS = new Set([
  "getTokenAccountsByOwner",
  "getMultipleAccounts",
  "getAccountInfo",
  "getBalance",
  "simulateTransaction",
  "getLatestBlockhash",
  "getBlockHeight",
  "getSlot",
  "getRecentPrioritizationFees",
  "sendTransaction",
  "getSignatureStatuses",
  "getGenesisHash",
  "getVersion",
]);

/** Far more than a 100-address getMultipleAccounts or a 1232-byte transaction needs. */
const MAX_BODY_BYTES = 64 * 1024;
/** web3.js batches only a few calls; keep one request from fanning out without bound. */
const MAX_BATCH = 20;

type Upstream = (url: string, init: RequestInit) => Promise<Response>;

export async function forwardRpc(request: Request, upstreamUrl: string, upstream: Upstream = fetch): Promise<Response> {
  const body = await request.text();
  if (body.length > MAX_BODY_BYTES) return rpcError(413, "Request too large");

  let calls: unknown;
  try {
    calls = JSON.parse(body);
  } catch {
    return rpcError(400, "Not JSON");
  }
  const list = Array.isArray(calls) ? calls : [calls];
  if (list.length === 0 || list.length > MAX_BATCH) return rpcError(400, `Send 1 to ${MAX_BATCH} calls`);
  const refused = list.find((call) => !isAllowedCall(call));
  if (refused !== undefined) {
    const method = typeof refused === "object" && refused && "method" in refused ? String(refused.method) : "(none)";
    return rpcError(400, `Method not allowed: ${method}`);
  }

  try {
    const response = await upstream(upstreamUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      cache: "no-store",
    });
    return new Response(await response.text(), {
      status: response.status,
      headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
    });
  } catch (error) {
    // The upstream URL may hold an API key: log the error's name only.
    console.error("Solana RPC unreachable:", error instanceof Error ? error.name : typeof error);
    return rpcError(502, "Solana RPC unreachable");
  }
}

function isAllowedCall(call: unknown): boolean {
  if (!call || typeof call !== "object") return false;
  const { jsonrpc, method } = call as { jsonrpc?: unknown; method?: unknown };
  return jsonrpc === "2.0" && typeof method === "string" && ALLOWED_METHODS.has(method);
}

function rpcError(status: number, message: string): Response {
  return Response.json({ jsonrpc: "2.0", id: null, error: { code: status, message } }, { status });
}
