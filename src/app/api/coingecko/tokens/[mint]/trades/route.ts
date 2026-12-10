import { getRecentTrades } from "@/adapters/coingecko/server";
import { isMint, respond } from "../../../respond";

export async function GET(_request: Request, { params }: RouteContext<"/api/coingecko/tokens/[mint]/trades">) {
  const { mint } = await params;
  if (!isMint(mint)) return Response.json({ error: "Not a mint address" }, { status: 400 });
  return respond(() => getRecentTrades(mint));
}
