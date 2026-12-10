"use client";

import { useMemo, type ReactNode } from "react";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import type { Adapter, WalletError } from "@solana/wallet-adapter-base";
import {
  createDefaultAuthorizationCache,
  createDefaultChainSelector,
  createDefaultWalletNotFoundHandler,
  registerMwa,
} from "@solana-mobile/wallet-standard-mobile";
import { RPC_URL } from "../rpc";

// Mobile Wallet Adapter registers itself only on Android Chrome (not in WebViews, not on iOS,
// not on desktop without a remote host). Module scope plus a guard: once per page load.
let mwaRegistered = false;
if (typeof window !== "undefined" && !mwaRegistered) {
  mwaRegistered = true;
  registerMwa({
    appIdentity: { name: "Dustwipe", uri: window.location.origin, icon: "favicon.ico" },
    authorizationCache: createDefaultAuthorizationCache(),
    chains: ["solana:mainnet"],
    chainSelector: createDefaultChainSelector(),
    onWalletNotFound: createDefaultWalletNotFoundHandler(),
  });
}

export function WalletProviders({ children }: { children: ReactNode }) {
  // Empty: Phantom, Solflare, Backpack and MWA all arrive through Wallet Standard.
  const wallets = useMemo<Adapter[]>(() => [], []);
  return (
    <ConnectionProvider endpoint={RPC_URL} config={{ commitment: "confirmed" }}>
      <WalletProvider wallets={wallets} autoConnect onError={(error: WalletError) => console.error(error)}>
        {children}
      </WalletProvider>
    </ConnectionProvider>
  );
}
