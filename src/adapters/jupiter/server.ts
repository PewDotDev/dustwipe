/**
 * Jupiter Swap V2 `/build` (ADR 0001): a quote and instructions for selling a whole holding to SOL.
 * Server-only: the optional JUPITER_API_KEY is read here and never leaves the server.
 * The browser reaches this only through the /api/jupiter/sell-quote route.
 *
 * Checked against developers.jup.ag and a live keyless call on 2026-12-10:
 *   GET https://api.jup.ag/swap/v2/build?inputMint&outputMint&amount&taker[&slippageBps][&wrapAndUnwrapSol]
 *   - GET only; ExactIn only; no Jupiter swap fee and no fee fields in the response.
 *   - No route is HTTP 400 {"error":"No routes found"}; other 400 bodies may be a ZodError object.
 *   - Keyless: 0.5 requests/s (a burst of about 5), then 429 with x-ratelimit-reset (unix seconds).
 *   - `priceImpactPct` is a ratio string ("0.001" = 0.1%).
 */
import "server-only";
import { cacheLife } from "next/cache";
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
  const params = new URLSearchParams({
    inputMint: mint,
    outputMint: SOL_MINT,
    amount,
    taker: owner,
    wrapAndUnwrapSol: "true",
    // Jupiter's real-time slippage estimate: thinly traded junk often needs more than a fixed 0.5%.
    slippageBps: "rtse",
  });
  const apiKey = process.env.JUPITER_API_KEY;
  const response = await fetch(`${BUILD_URL}?${params}`, {
    headers: { accept: "application/json", ...(apiKey && { "x-api-key": apiKey }) },
  });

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
