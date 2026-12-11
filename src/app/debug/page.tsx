import type { Metadata } from "next";
import { DebugView } from "./debug-view";

/** Maintainer page for tuning the cut-offs against real wallets. Not linked from anywhere. */
export const metadata: Metadata = {
  title: "Dustwipe debug",
  robots: { index: false, follow: false },
};

export default function DebugPage() {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-4 py-8">
      <h1 className="text-2xl font-bold tracking-tight">Debug</h1>
      <DebugView />
    </main>
  );
}
