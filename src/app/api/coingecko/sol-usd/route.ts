import { getSolUsdPrice } from "@/adapters/coingecko/server";
import { respond } from "../respond";

export async function GET() {
  return respond(async () => ({ usd: await getSolUsdPrice() }));
}
