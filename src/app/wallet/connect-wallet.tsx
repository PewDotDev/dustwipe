"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useWallet, type Wallet } from "@solana/wallet-adapter-react";
import { WalletReadyState } from "@solana/wallet-adapter-base";
import { SolanaMobileWalletAdapterWalletName } from "@solana-mobile/wallet-standard-mobile";
import { useWalletError } from "./wallet-providers";

type Choices =
  | { mode: "loading" }
  | { mode: "wallets"; wallets: Wallet[] } // desktop extensions, or the host wallet in an in-app browser
  | { mode: "mwa"; wallet: Wallet } // Android Chrome
  | { mode: "deeplink" } // iOS Safari and other mobile browsers without a wallet
  | { mode: "none" }; // desktop without an extension

/** Wallets register asynchronously; wait this long before deciding none are there. */
const REGISTRATION_GRACE_MS = 600;

function platform() {
  const ua = navigator.userAgent;
  const isIOS = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/i.test(ua);
  return { isMobile: isIOS || isAndroid };
}

const noSubscription = () => () => {};

/** False during server rendering and hydration, true afterwards: wallet state exists only in the browser. */
export function useMounted(): boolean {
  return useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
}

function useWalletChoices(): Choices {
  const mounted = useMounted();
  const { wallets } = useWallet();
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), REGISTRATION_GRACE_MS);
    return () => clearTimeout(timer);
  }, []);

  const installed = wallets.filter((w) => w.readyState === WalletReadyState.Installed);
  const injected = installed.filter((w) => w.adapter.name !== SolanaMobileWalletAdapterWalletName);
  const mwa = installed.find((w) => w.adapter.name === SolanaMobileWalletAdapterWalletName);

  if (!mounted || (!settled && installed.length === 0)) return { mode: "loading" };
  const { isMobile } = platform();
  // Inside a wallet's in-app browser only that wallet is injected (MWA never registers in a WebView).
  if (injected.length > 0) return { mode: "wallets", wallets: injected };
  if (mwa) return { mode: "mwa", wallet: mwa };
  if (!settled) return { mode: "loading" };
  return isMobile ? { mode: "deeplink" } : { mode: "none" };
}

export function ConnectWallet() {
  const choices = useWalletChoices();
  const { select: selectWallet, connecting } = useWallet();
  const { userAsked } = useWalletError();
  const select: typeof selectWallet = (name) => {
    userAsked();
    selectWallet(name);
  };

  switch (choices.mode) {
    case "loading":
      return <div aria-hidden className="h-12 animate-pulse rounded-xl bg-surface" />;
    case "wallets":
      return (
        <ul className="flex flex-col gap-2">
          {choices.wallets.map((wallet) => (
            <li key={wallet.adapter.name}>
              <WalletButton
                icon={wallet.adapter.icon}
                label={`Connect ${wallet.adapter.name}`}
                disabled={connecting}
                onClick={() => select(wallet.adapter.name)}
              />
            </li>
          ))}
        </ul>
      );
    case "mwa":
      return (
        <WalletButton
          icon={choices.wallet.adapter.icon}
          label="Use Installed Wallet"
          disabled={connecting}
          onClick={() => select(choices.wallet.adapter.name)}
        />
      );
    case "deeplink":
      return <OpenInWalletLinks />;
    case "none":
      return (
        <p className="text-muted">
          No Solana wallet found in this browser. Install{" "}
          <ExternalLink href="https://phantom.com/download">Phantom</ExternalLink>,{" "}
          <ExternalLink href="https://solflare.com/download">Solflare</ExternalLink> or{" "}
          <ExternalLink href="https://backpack.app/download">Backpack</ExternalLink>, then reload this page.
        </p>
      );
  }
}

function OpenInWalletLinks() {
  const url = encodeURIComponent(window.location.href);
  const ref = encodeURIComponent(window.location.origin);
  const links = [
    { name: "Phantom", href: `https://phantom.com/ul/browse/${url}?ref=${ref}` },
    { name: "Solflare", href: `https://solflare.com/ul/v1/browse/${url}?ref=${ref}` },
  ];
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-muted">Open Dustwipe inside your wallet app to connect.</p>
      {links.map(({ name, href }) => (
        <a
          key={name}
          href={href}
          className="flex h-12 items-center justify-center rounded-xl bg-foreground font-semibold text-background"
        >
          Open in {name}
        </a>
      ))}
    </div>
  );
}

function WalletButton({
  icon,
  label,
  disabled,
  onClick,
}: {
  icon: string;
  label: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex h-12 w-full items-center justify-center gap-3 rounded-xl bg-foreground font-semibold text-background disabled:opacity-60"
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- wallet icons are data URIs */}
      <img src={icon} alt="" width={24} height={24} className="rounded" />
      {label}
    </button>
  );
}

function ExternalLink({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-4">
      {children}
    </a>
  );
}
