"use client";

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import type { Adapter, WalletError } from "@solana/wallet-adapter-base";
import {
  createDefaultAuthorizationCache,
  createDefaultChainSelector,
  createDefaultWalletNotFoundHandler,
  registerMwa,
} from "@solana-mobile/wallet-standard-mobile";
import { rpcEndpoint } from "../rpc";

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

/** The last wallet error (a refused or failed connect), until it is dismissed. */
const WalletErrorContext = createContext<{ error?: WalletError; dismiss: () => void }>({ dismiss: () => {} });

export function useWalletError() {
  return useContext(WalletErrorContext);
}

export function WalletProviders({ children }: { children: ReactNode }) {
  // Empty: Phantom, Solflare, Backpack and MWA all arrive through Wallet Standard.
  const wallets = useMemo<Adapter[]>(() => [], []);
  const [error, setError] = useState<WalletError>();
  const walletError = useMemo(() => ({ error, dismiss: () => setError(undefined) }), [error]);
  return (
    <ConnectionProvider endpoint={rpcEndpoint()} config={{ commitment: "confirmed" }}>
      <WalletProvider
        wallets={wallets}
        autoConnect
        onError={(error: WalletError) => {
          console.error(error);
          setError(error);
        }}
      >
        <WalletErrorContext.Provider value={walletError}>{children}</WalletErrorContext.Provider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
