import Link from "next/link";
import { Suspense } from "react";
import { buildCards, type Card } from "@/engine";
import { DEMO_OWNER, createDemoAdapters } from "@/adapters/fixture";

export default function Home(props: PageProps<"/">) {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-6 px-4 py-8">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">Dustwipe</h1>
      </header>
      <Suspense fallback={<CardSkeletons />}>
        <Holdings searchParams={props.searchParams} />
      </Suspense>
    </main>
  );
}

async function Holdings({ searchParams }: { searchParams: PageProps<"/">["searchParams"] }) {
  const { demo } = await searchParams;
  if (demo !== "1") {
    return (
      <p className="text-muted">
        Wallet connection is coming soon. Try the{" "}
        <Link href="/?demo=1" className="text-foreground underline underline-offset-4">
          demo wallet
        </Link>
        .
      </p>
    );
  }

  const { wallet, market } = createDemoAdapters();
  const { cards } = await buildCards({ owner: DEMO_OWNER, wallet, market });

  return (
    <section aria-label="Holdings" className="flex flex-col gap-3">
      <p className="self-start rounded-full border border-amber-400/40 bg-amber-400/10 px-3 py-1 text-xs font-medium text-amber-300">
        Demo data
      </p>
      <ul className="flex flex-col gap-3">
        {cards.map((card) => (
          <HoldingCard key={card.account} card={card} />
        ))}
      </ul>
    </section>
  );
}

function HoldingCard({ card }: { card: Card }) {
  return (
    <li className="rounded-2xl bg-surface p-4">
      <h2 className="truncate text-lg font-semibold">{card.symbol}</h2>
      <p className="truncate text-sm text-muted">{card.name}</p>
      <p className="mt-2 tabular-nums">
        {card.balance} {card.symbol}
      </p>
    </li>
  );
}

function CardSkeletons() {
  return (
    <ul aria-hidden className="flex flex-col gap-3">
      {[0, 1, 2].map((i) => (
        <li key={i} className="h-24 animate-pulse rounded-2xl bg-surface" />
      ))}
    </ul>
  );
}
