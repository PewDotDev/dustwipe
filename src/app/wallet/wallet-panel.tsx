"use client";

import { useEffect, useMemo, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { buildCards, type CleanupView } from "@/engine";
import { createRpcWalletReader } from "@/adapters/rpc/wallet-reader";
import { createMarketApi } from "@/adapters/market-api";
import { createSwapApi } from "@/adapters/swap-api";
import { createRpcChain, createRpcPriorityFees } from "@/adapters/rpc/chain";
import { shortAddress } from "../holding-card";
import { RPC_URL } from "../rpc";
import { DeckSkeleton, SwipeDeck } from "../deck/swipe-deck";
import { ConnectWallet, useMounted } from "./connect-wallet";

const quoter = createSwapApi();

/** Connect options until a wallet is connected, then that wallet's holdings. */
export function WalletPanel() {
  const mounted = useMounted();
  const { publicKey, disconnect } = useWallet();

  if (!mounted) return <div aria-hidden className="mx-auto h-12 w-full max-w-md animate-pulse rounded-xl bg-surface" />;
  if (!publicKey) {
    return (
      <div className="mx-auto w-full max-w-md">
        <ConnectWallet />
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

type Reading = { status: "loading" } | { status: "error"; message: string } | { status: "done"; view: CleanupView };

function WalletHoldings({ owner }: { owner: string }) {
  const [reading, setReading] = useState<Reading>({ status: "loading" });
  const { connection } = useConnection();
  const { signAllTransactions, sendTransaction } = useWallet();
  const chain = useMemo(
    () => createRpcChain(connection, { signAllTransactions, sendTransaction }),
    [connection, signAllTransactions, sendTransaction],
  );
  const fees = useMemo(() => createRpcPriorityFees(connection), [connection]);

  useEffect(() => {
    let cancelled = false;
    buildCards({ owner, wallet: createRpcWalletReader(RPC_URL), market: createMarketApi() }).then(
      (view) => !cancelled && setReading({ status: "done", view }),
      (error: unknown) =>
        !cancelled &&
        setReading({ status: "error", message: error instanceof Error ? error.message : String(error) }),
    );
    return () => {
      cancelled = true;
    };
  }, [owner]);

  if (reading.status === "loading") return <DeckSkeleton />;
  if (reading.status === "error") {
    return <p className="text-muted">Couldn&apos;t read your wallet. Please try again. ({reading.message})</p>;
  }
  if (reading.view.cards.length === 0 && reading.view.emptyAccounts.length === 0) {
    return <p className="text-muted">Nothing to clean up here.</p>;
  }
  return <SwipeDeck view={reading.view} owner={owner} quoter={quoter} chain={chain} fees={fees} />;
}
