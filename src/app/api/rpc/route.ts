import { PUBLIC_MAINNET_RPC, forwardRpc } from "@/adapters/rpc/proxy";

/**
 * POST a JSON-RPC call (or batch) → the upstream Solana RPC's answer, status included. The browser
 * reaches Solana only through here: SOLANA_RPC_URL (which may carry a provider key) stays on the server.
 */
export async function POST(request: Request) {
  return forwardRpc(request, process.env.SOLANA_RPC_URL || PUBLIC_MAINNET_RPC);
}
