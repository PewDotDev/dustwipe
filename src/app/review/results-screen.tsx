"use client";

import { useState } from "react";
import { retryOf, type Address, type PriorityFees, type Review, type SwapQuoter } from "@/engine";
import type { Chain } from "@/adapters/chain";
import { approveTransactions, prepareTransactions, type Dropped, type TransactionResult } from "./approve";
import { WarningIcon } from "../deck/icons";

/**
 * What happened: each transaction done or failed, with a plain-language reason and an explorer
 * link. "Retry failed" rebuilds, re-checks and re-sends only the failed transactions' holdings.
 */
export function ResultsScreen({
  owner,
  review,
  results: initialResults,
  dropped: initialDropped,
  chain,
  fees,
  quoter,
  symbolOf,
}: {
  owner: Address;
  review: Review;
  results: TransactionResult[];
  /** Holdings left out when the plan was checked again right before signing. */
  dropped: Dropped[];
  chain: Chain;
  fees: PriorityFees;
  quoter: SwapQuoter;
  symbolOf: (account: Address) => string;
}) {
  const [results, setResults] = useState(initialResults);
  const [dropped, setDropped] = useState<Dropped[]>(initialDropped);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState(false);
  const failed = results.filter((result) => result.status === "failed");
  const done = results.length - failed.length;

  async function retryFailed() {
    setRetrying(true);
    setRetryError(false);
    try {
      // Rebuilt from scratch: Sells get a fresh quote; sold accounts whose close failed are only closed.
      const prepared = await prepareTransactions({ owner, review, fees, quoter, chain, ...retryOf(results) });
      const retried = await approveTransactions({ owner, plan: prepared.plan, chain });
      setResults([...results.filter((result) => result.status === "done"), ...retried]);
      setDropped(prepared.dropped);
    } catch (error) {
      console.error(error);
      setRetryError(true);
    } finally {
      setRetrying(false);
    }
  }

  return (
    <section aria-labelledby="results-title" className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-5">
      <h2 id="results-title" className="text-lg font-semibold">
        {failed.length === 0 ? "All done" : `${done} of ${results.length} done`}
        {chain.demo && <span className="sr-only"> (demo)</span>}
      </h2>

      {chain.demo && (
        <p className="rounded-3xl border border-amber-400/40 bg-amber-400/10 px-5 py-3 text-sm text-amber-200">
          Demo results: nothing was signed or sent, and no wallet changed. Real results link to Solana Explorer.
        </p>
      )}

      <ul className="flex flex-col divide-y divide-white/10 rounded-3xl bg-surface px-5" aria-live="polite">
        {results.map(({ transaction, status, reason, explorerUrl }, i) => (
          <li key={`${transaction.holdings.join()}-${i}`} className="flex flex-col gap-1 py-3">
            <div className="flex items-center justify-between gap-3">
              <span className="font-semibold">{transaction.label}</span>
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${
                  status === "done" ? "bg-emerald-400/15 text-emerald-300" : "bg-rose-400/15 text-rose-300"
                }`}
              >
                {status === "done" ? "Done" : "Failed"}
                {chain.demo && " · demo"}
              </span>
            </div>
            {reason && <p className="text-sm text-muted">{reason}</p>}
            {explorerUrl && (
              <a
                href={explorerUrl}
                target="_blank"
                rel="noreferrer"
                className="flex min-h-11 items-center self-start text-sm text-sky-300 underline underline-offset-4"
              >
                View on Solana Explorer
              </a>
            )}
          </li>
        ))}
      </ul>

      {dropped.length > 0 && (
        <div className="flex flex-col gap-2 rounded-3xl border border-amber-400/30 bg-amber-400/5 px-5 py-4 text-sm">
          <p className="flex items-center gap-2 font-semibold text-amber-300">
            <WarningIcon className="h-4 w-4 shrink-0" /> Left out
          </p>
          <ul className="flex flex-col gap-2">
            {dropped.map(({ accounts, reason }) => (
              <li key={accounts.join()}>
                <span className="font-semibold">{accounts.map(symbolOf).join(", ")}</span>
                <span className="text-muted">: {reason}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-col gap-2">
        {failed.length > 0 && (
          <button
            type="button"
            disabled={retrying}
            onClick={() => void retryFailed()}
            className="min-h-14 rounded-full bg-sky-400 px-6 font-heading text-lg font-semibold text-background transition hover:bg-sky-300 disabled:cursor-not-allowed disabled:bg-zinc-700 disabled:text-zinc-400"
          >
            {retrying ? "Retrying…" : `Retry failed · ${failed.length}`}
          </button>
        )}
        {retryError && (
          <p className="text-center text-xs text-muted" aria-live="polite">
            Couldn&apos;t reach the network. Try again in a moment.
          </p>
        )}
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="min-h-11 self-center rounded-full px-4 text-sm font-semibold text-sky-300 hover:bg-white/5"
        >
          Done, read my wallet again
        </button>
      </div>
    </section>
  );
}
