import Link from "next/link";
import { Suspense } from "react";
import { WalletPanel } from "./wallet/wallet-panel";
import { DemoDeck } from "./deck/demo-deck";
import { DeckSkeleton } from "./deck/swipe-deck";

export default function Home(props: PageProps<"/">) {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-4 px-4 pt-4 pb-24 sm:pt-8">
      <Suspense
        fallback={
          <>
            <Header />
            <DeckSkeleton />
          </>
        }
      >
        <Content searchParams={props.searchParams} />
      </Suspense>
    </main>
  );
}

function Header({ demo = false }: { demo?: boolean }) {
  return (
    <header className="flex items-center justify-between gap-3">
      <h1 className="text-2xl font-bold tracking-tight">Dustwipe</h1>
      {demo && (
        <p className="rounded-full border border-amber-400/40 bg-amber-400/10 px-3 py-1 text-xs font-medium text-amber-300">
          Demo data
        </p>
      )}
    </header>
  );
}

async function Content({ searchParams }: { searchParams: PageProps<"/">["searchParams"] }) {
  const { demo } = await searchParams;
  if (demo === "1") {
    return (
      <>
        <Header demo />
        <DemoDeck />
      </>
    );
  }
  return (
    <>
      <Header />
      <div className="flex flex-1 flex-col gap-6">
        <WalletPanel />
        <p className="mx-auto w-full max-w-md text-sm text-muted">
          No wallet? Try the{" "}
          <Link href="/?demo=1" className="text-foreground underline underline-offset-4">
            demo wallet
          </Link>
          .
        </p>
      </div>
    </>
  );
}
