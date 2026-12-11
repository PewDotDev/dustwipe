import { connection, type NextRequest } from "next/server";
import { RATE_LIMITED, getFreshSellQuote, getSellQuote } from "@/adapters/jupiter/server";
import { isMint } from "../../coingecko/respond";

const MAX_U64 = 2n ** 64n - 1n;

/**
 * GET ?owner=&mint=&amount=[&fresh=1] → { quote } (null when nobody will buy it), 429 + Retry-After
 * when rate limited (as the Coingecko routes answer). `fresh=1` skips the cache, for a Sell about to be signed.
 */
export async function GET(request: NextRequest) {
  await connection();
  const params = request.nextUrl.searchParams;
  const owner = params.get("owner") ?? "";
  const mint = params.get("mint") ?? "";
  const amount = params.get("amount") ?? "";
  if (!isMint(owner)) return Response.json({ error: "Pass ?owner=<wallet address>" }, { status: 400 });
  if (!isMint(mint)) return Response.json({ error: "Pass ?mint=<mint address>" }, { status: 400 });
  if (!/^[1-9]\d*$/.test(amount) || BigInt(amount) > MAX_U64) {
    return Response.json({ error: "Pass ?amount=<whole balance in base units>" }, { status: 400 });
  }

  try {
    const quote = params.get("fresh") === "1" ? await getFreshSellQuote(owner, mint, amount) : await getSellQuote(owner, mint, amount);
    return Response.json({ quote });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.startsWith(RATE_LIMITED)) {
      const retryAfter = message.slice(RATE_LIMITED.length);
      return Response.json(
        { error: "Sale prices are busy, retrying shortly" },
        { status: 429, headers: { "retry-after": retryAfter } },
      );
    }
    console.error("Jupiter quote failed:", message);
    return Response.json({ error: "Sale prices are unavailable right now" }, { status: 502 });
  }
}
