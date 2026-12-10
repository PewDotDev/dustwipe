"use client";

import { useEffect, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { buildCards, type CleanupView } from "@/engine";
import { createRpcWalletReader } from "@/adapters/rpc/wallet-reader";
import { createMarketApi } from "@/adapters/market-api";
import { createSwapApi } from "@/adapters/swap-api";
import { HoldingCard, shortAddress } from "../holding-card";
import { RPC_URL } from "../rpc";
import { Attribution } from "../attribution";
import { ConnectWallet, useMounted } from "./connect-wallet";
import { useConfirmedCards } from "../use-confirmed-cards";

const quoter = createSwapApi();

/** Connect options until a wallet is connected, then that wallet's holdings. */
export function WalletPanel() {
  const mounted = useMounted();
  const { publicKey, disconnect } = useWallet();

  if (!mounted) return <div aria-hidden className="h-12 animate-pulse rounded-xl bg-surface" />;
  if (!publicKey) return <ConnectWallet />;

  const owner = publicKey.toBase58();
  return (
    <section className="flex flex-col gap-4">
      <div className="flex items-center justify-between text-sm">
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
  const { cards } = useConfirmedCards(reading.status === "done" ? reading.view : undefined, { owner, quoter });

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

  if (reading.status === "loading") {
    return (
      <ul aria-label="Reading your wallet" className="flex flex-col gap-3">
        {[0, 1, 2].map((i) => (
          <li key={i} className="h-24 animate-pulse rounded-2xl bg-surface" />
        ))}
      </ul>
    );
  }
  if (reading.status === "error") {
    return <p className="text-muted">Couldn&apos;t read your wallet. Please try again. ({reading.message})</p>;
  }

  const { protectedTokens, emptyAccounts } = reading.view;
  const emptyRent = emptyAccounts.reduce((sum, { rentLamports }) => sum + rentLamports, 0n);
  const cantRemove = cards.filter((card) => card.keepOnly).length;
  return (
    <section aria-label="Holdings" className="flex flex-col gap-3">
      <ul className="flex flex-col gap-1 text-sm text-muted">
        {emptyAccounts.length > 0 && (
          <li>
            Close {emptyAccounts.length} empty {emptyAccounts.length === 1 ? "account" : "accounts"} · +
            {formatSol(emptyRent)} SOL
          </li>
        )}
        {protectedTokens.length > 0 && <li>Keep {protectedTokens.length} (your main funds, never touched)</li>}
        {cantRemove > 0 && <li>Can&apos;t remove {cantRemove}</li>}
      </ul>
      {cards.length === 0 ? (
        <p className="text-muted">Nothing to clean up here.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {cards.map((card) => (
            <HoldingCard key={card.account} card={card} />
          ))}
        </ul>
      )}
      <Attribution />
    </section>
  );
}

function formatSol(lamports: bigint): string {
  return (Number(lamports) / 1e9).toFixed(4);
}
