/**
 * Jupiter Swap V2 `/build` (ADR 0001): the request for selling a whole holding to SOL and how its
 * answer reads, independent of who sends it. The server sends it (./server); so does the demo
 * recording script.
 *
 * Checked against developers.jup.ag and a live keyless call on 2026-12-10:
 *   GET https://api.jup.ag/swap/v2/build?inputMint&outputMint&amount&taker[&slippageBps][&wrapAndUnwrapSol]
 *   - GET only; ExactIn only; no Jupiter swap fee and no fee fields in the response.
 *   - No route is HTTP 400 {"error":"No routes found"}; other 400 bodies may be a ZodError object.
 *   - Keyless: 0.5 requests/s (a burst of about 5), then 429 with x-ratelimit-reset (unix seconds).
 *   - `priceImpactPct` is a ratio string ("0.001" = 0.1%).
 */
import type { Address, InstructionData } from "@/engine";
import type { SellQuoteJson } from "./wire";

const BUILD_URL = "https://api.jup.ag/swap/v2/build";
const SOL_MINT = "So11111111111111111111111111111111111111112";

/** Prefix of the error thrown when Jupiter is rate limiting us; the rest is the seconds to wait. */
export const RATE_LIMITED = "JUPITER_RATE_LIMITED:";

interface BuildResponse {
  inputMint: string;
  inAmount: string;
  outAmount: string;
  otherAmountThreshold: string;
  priceImpactPct?: string;
  computeBudgetInstructions?: InstructionData[];
  setupInstructions?: InstructionData[];
  swapInstruction: InstructionData;
  cleanupInstruction?: InstructionData | null;
  otherInstructions?: InstructionData[];
  addressesByLookupTableAddress?: Record<Address, Address[]> | null;
}

/** The `/build` URL for selling `amount` (base units) of `mint` from `owner`'s wallet for SOL. */
export function sellAllUrl(owner: Address, mint: Address, amount: string): string {
  const params = new URLSearchParams({
    inputMint: mint,
    outputMint: SOL_MINT,
    amount,
    taker: owner,
    wrapAndUnwrapSol: "true",
    // Jupiter's real-time slippage estimate: thinly traded junk often needs more than a fixed 0.5%.
    slippageBps: "rtse",
  });
  return `${BUILD_URL}?${params}`;
}

/**
 * Reads Jupiter's answer: the quote, or null when Jupiter has no route. Throws on anything else;
 * a rate limit throws an error whose message starts with RATE_LIMITED.
 */
export async function readSellAllResponse(response: Response, amount: string): Promise<SellQuoteJson | null> {
  if (response.status === 429) {
    const reset = Number(response.headers.get("x-ratelimit-reset"));
    const waitSeconds = Number.isFinite(reset) && reset > 0 ? Math.max(1, Math.ceil(reset - Date.now() / 1000)) : 2;
    throw new Error(`${RATE_LIMITED}${waitSeconds}`);
  }
  const body = (await response.json().catch(() => null)) as (BuildResponse & { error?: unknown }) | null;
  if (response.status === 400 && body?.error === "No routes found") return null;
  if (!response.ok || !body) {
    const detail = typeof body?.error === "string" ? body.error : "unexpected response";
    throw new Error(`Jupiter /build responded ${response.status}: ${detail}`);
  }
  if (body.inAmount !== amount) {
    throw new Error(`Jupiter quoted ${body.inAmount} instead of the whole holding (${amount})`);
  }

  const priceImpact = Number(body.priceImpactPct ?? 0);
  return {
    inputMint: body.inputMint,
    inAmount: body.inAmount,
    outLamports: body.outAmount,
    minOutLamports: body.otherAmountThreshold,
    priceImpact: Number.isFinite(priceImpact) ? Math.max(0, priceImpact) : 0,
    computeBudgetInstructions: body.computeBudgetInstructions ?? [],
    setupInstructions: body.setupInstructions ?? [],
    swapInstruction: body.swapInstruction,
    ...(body.cleanupInstruction && { cleanupInstruction: body.cleanupInstruction }),
    otherInstructions: body.otherInstructions ?? [],
    addressLookupTables: body.addressesByLookupTableAddress ?? {},
  };
}
