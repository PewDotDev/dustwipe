import type { NextRequest } from "next/server";
import { getTopPools } from "@/adapters/coingecko/server";
import { mintsFrom, respond } from "../respond";

export async function GET(request: NextRequest) {
  const mints = mintsFrom(request);
  if (mints instanceof Response) return mints;
  return respond(() => getTopPools(mints));
}
