"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { buildCards, describeProblem, emptyState, type CleanupView } from "@/engine";
import { createRpcWalletReader } from "@/adapters/rpc/wallet-reader";
import { createMarketApi } from "@/adapters/market-api";
import { createSwapApi } from "@/adapters/swap-api";
import { createRpcChain, createRpcPriorityFees } from "@/adapters/rpc/chain";
import { shortAddress } from "../holding-card";
import { rpcEndpoint } from "../rpc";
import { DeckSkeleton, SwipeDeck } from "../deck/swipe-deck";
import { ConnectWallet, useMounted } from "./connect-wallet";
import { useWalletError } from "./wallet-providers";
import { EmptyNotice, ProblemNotice } from "../problem-notice";

const quoter = createSwapApi();

/** Connect options (and the demo wallet link) until a wallet is connected, then that wallet's holdings. */
export function WalletPanel() {
  const mounted = useMounted();
  const { publicKey, disconnect, wallet, connect } = useWallet();
  const { error: walletError, dismiss, userAsked } = useWalletError();

  if (!mounted) return <div aria-hidden className="mx-auto h-12 w-full max-w-md animate-pulse rounded-xl bg-surface" />;
  if (!publicKey) {
    return (
      <div className="mx-auto flex w-full max-w-md flex-col gap-4">
        <div className="flex flex-col gap-2">
          <h2 className="font-heading text-xl font-semibold">Clean up your Solana wallet</h2>
          <p className="text-sm text-muted">
            Connect a wallet to go through its tokens one card at a time: each one explained in plain words, with
            what you&apos;d get back for removing it. Nothing changes in your wallet until you approve at the end.
          </p>
        </div>
        {walletError && (
          <ProblemNotice
            compact
            problem={describeProblem(walletError)}
            onRetry={() => {
              dismiss();
              userAsked();
              if (wallet) connect().catch(() => {});
            }}
          />
        )}
        <ConnectWallet />
        <p className="text-sm text-muted">
          No wallet? Try the{" "}
          <Link href="/?demo=1" className="text-foreground underline underline-offset-4">
            demo wallet
          </Link>
          .
        </p>
      </div>
    );
  }

  const owner = publicKey.toBase58();
  return (
    <section className="flex flex-1 flex-col gap-4">
      <div className="flex items-center justify-between text-sm lg:mx-auto lg:w-[47rem]">
        <span className="text-muted">
          Connected <span className="font-mono text-foreground">{shortAddress(owner)}</span>
        </span>
        <button type="button" onClick={() => disconnect()} className="text-muted underline underline-offset-4">
          Disconnect
        </button>
      </div>
      <WalletHoldings key={owner} owner={owner} />
    </section>
  );
}

type Reading = { status: "loading" } | { status: "error"; error: unknown } | { status: "done"; view: CleanupView };

function WalletHoldings({ owner }: { owner: string }) {
  const [reading, setReading] = useState<Reading>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const { connection } = useConnection();
  const { signAllTransactions, sendTransaction } = useWallet();
  const chain = useMemo(
    () => createRpcChain(connection, { signAllTransactions, sendTransaction }),
    [connection, signAllTransactions, sendTransaction],
  );
  const fees = useMemo(() => createRpcPriorityFees(connection), [connection]);

  useEffect(() => {
    let cancelled = false;
    buildCards({ owner, wallet: createRpcWalletReader(rpcEndpoint()), market: createMarketApi() }).then(
      (view) => !cancelled && setReading({ status: "done", view }),
      (error: unknown) => {
        console.error(error);
        if (!cancelled) setReading({ status: "error", error });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [owner, attempt]);

  function retry() {
    setReading({ status: "loading" });
    setAttempt((n) => n + 1);
  }

  if (reading.status === "loading") return <DeckSkeleton />;
  if (reading.status === "error") return <ProblemNotice problem={describeProblem(reading.error)} onRetry={retry} />;
  const empty = emptyState(reading.view);
  if (empty) return <EmptyNotice {...empty} />;
  return <SwipeDeck view={reading.view} owner={owner} quoter={quoter} chain={chain} fees={fees} />;
}
