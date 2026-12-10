"use client";

import { useState, type FormEvent } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { buildCards, type CleanupView } from "@/engine";
import { createRpcWalletReader } from "@/adapters/rpc/wallet-reader";
import { createMarketApi } from "@/adapters/market-api";
import { DEMO_OWNER, createDemoAdapters } from "@/adapters/fixture";
import { CATEGORY_BADGES } from "../holding-card";
import { Attribution } from "../attribution";
import { RPC_URL } from "../rpc";

type Inspection =
  | { status: "idle" }
  | { status: "loading"; owner: string }
  | { status: "error"; owner: string; message: string }
  | { status: "done"; owner: string; view: CleanupView };

/** Read-only: reads a wallet and shows each holding's raw data, Category and reason line. */
export function DebugView() {
  const { publicKey } = useWallet();
  const [address, setAddress] = useState("");
  const [inspection, setInspection] = useState<Inspection>({ status: "idle" });

  async function inspect(owner: string) {
    setInspection({ status: "loading", owner });
    try {
      const demo = owner === "demo";
      const adapters = demo
        ? createDemoAdapters()
        : { wallet: createRpcWalletReader(RPC_URL), market: createMarketApi() };
      const view = await buildCards({ owner: demo ? DEMO_OWNER : owner, ...adapters });
      setInspection({ status: "done", owner, view });
    } catch (error) {
      setInspection({ status: "error", owner, message: error instanceof Error ? error.message : String(error) });
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    const owner = address.trim();
    if (owner) void inspect(owner);
  }

  return (
    <div className="flex flex-col gap-6">
      <form onSubmit={onSubmit} className="flex flex-wrap gap-2">
        <label htmlFor="debug-address" className="sr-only">
          Wallet address
        </label>
        <input
          id="debug-address"
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          placeholder="Wallet address (or “demo”)"
          spellCheck={false}
          autoComplete="off"
          className="min-w-0 flex-1 rounded-xl bg-surface px-3 py-2 font-mono text-sm"
        />
        <button type="submit" className="min-h-11 rounded-xl bg-foreground px-4 text-sm font-medium text-background">
          Inspect
        </button>
        {publicKey && (
          <button
            type="button"
            onClick={() => void inspect(publicKey.toBase58())}
            className="min-h-11 rounded-xl border border-muted/40 px-4 text-sm"
          >
            Use connected wallet
          </button>
        )}
      </form>

      {inspection.status === "loading" && <p className="text-muted">Reading {inspection.owner}…</p>}
      {inspection.status === "error" && (
        <p className="text-pink-300">
          Couldn&apos;t read {inspection.owner}: {inspection.message}
        </p>
      )}
      {inspection.status === "done" && <Report view={inspection.view} />}
    </div>
  );
}

function Report({ view }: { view: CleanupView }) {
  const { cards, protectedTokens, emptyAccounts } = view;
  return (
    <section className="flex flex-col gap-4">
      <p className="text-sm text-muted">
        {cards.length} cards · {protectedTokens.length} protected · {emptyAccounts.length} empty accounts
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-muted">
            <tr>
              <th className="p-2">Token</th>
              <th className="p-2">Category</th>
              <th className="p-2">Reason line</th>
              <th className="p-2">Raw data</th>
            </tr>
          </thead>
          <tbody>
            {cards.map((card) => (
              <tr key={card.account} className="border-t border-muted/20 align-top">
                <td className="p-2">
                  <div className="font-medium">{card.symbol === card.mint ? "?" : card.symbol}</div>
                  <div className="text-muted">{card.name === card.mint ? "Unknown token" : card.name}</div>
                  <div className="font-mono text-xs text-muted">{card.mint}</div>
                  <div className="tabular-nums">{card.balance}</div>
                </td>
                <td className="p-2 whitespace-nowrap">
                  {card.category
                    ? `${CATEGORY_BADGES[card.category.name].label}${card.category.provisional ? " (provisional)" : ""}`
                    : `Keep only (${card.keepOnly?.reason})`}
                </td>
                <td className="p-2">{card.reason}</td>
                <td className="p-2">
                  <pre className="max-w-md overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-surface p-2 text-xs">
                    {toJson({
                      market: card.market,
                      account: card.account,
                      program: card.program,
                      rentLamports: card.rentLamports,
                      extensions: card.extensions,
                    })}
                  </pre>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details>
        <summary className="cursor-pointer text-sm text-muted">Protected tokens and empty accounts</summary>
        <pre className="mt-2 overflow-x-auto rounded-lg bg-surface p-2 text-xs">
          {toJson({ protectedTokens, emptyAccounts })}
        </pre>
      </details>
      <Attribution />
    </section>
  );
}

function toJson(value: unknown): string {
  return JSON.stringify(value, (_key, item) => (typeof item === "bigint" ? item.toString() : item), 2);
}
