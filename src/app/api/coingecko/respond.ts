/** Shared plumbing for the Coingecko API routes: input checks and error responses. */
import { connection, type NextRequest } from "next/server";
import { hasApiKey } from "@/adapters/coingecko/server";

const MINT_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** More than any real wallet needs; keeps a single request from fanning out without bound. */
const MAX_MINTS = 500;

export function isMint(value: string): boolean {
  return MINT_PATTERN.test(value);
}

/** Reads `?mints=a,b,c`, or explains what is wrong with it. */
export function mintsFrom(request: NextRequest): string[] | Response {
  const mints = (request.nextUrl.searchParams.get("mints") ?? "").split(",").filter(Boolean);
  if (mints.length === 0) return Response.json({ error: "Pass ?mints=<comma-separated mint addresses>" }, { status: 400 });
  if (mints.length > MAX_MINTS) return Response.json({ error: `At most ${MAX_MINTS} mints` }, { status: 400 });
  const invalid = mints.find((mint) => !isMint(mint));
  if (invalid) return Response.json({ error: `Not a mint address: ${invalid}` }, { status: 400 });
  return mints;
}

/** Runs a Coingecko lookup at request time and returns it as JSON, or a 429/502/503 that never leaks the key. */
export async function respond(load: () => Promise<unknown>): Promise<Response> {
  await connection();
  if (!hasApiKey()) {
    return Response.json({ error: "Market data is not configured on this server" }, { status: 503 });
  }
  try {
    return Response.json(await load());
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("Coingecko lookup failed:", message);
    if (/\b429\b/.test(message)) {
      return Response.json({ error: "Market data is busy right now" }, { status: 429, headers: { "retry-after": "60" } });
    }
    return Response.json({ error: "Market data is unavailable right now" }, { status: 502 });
  }
}
