/**
 * Every cut-off and list the cleanup engine uses lives here.
 * Mints verified on mainnet on 2026-12-10 (see the research notes for sources).
 */
import type { Address } from "./ports";

/**
 * Protected tokens: never get a card, always counted as Keep.
 * Native SOL has no token account, so it never appears as a holding at all.
 */
export const PROTECTED_MINTS: Readonly<Record<Address, string>> = {
  // Wrapped SOL (Token program, and the Token-2022 native mint)
  So11111111111111111111111111111111111111112: "wSOL",
  "9pan9bMn5HatX4EJdBwg9VgCa7Uz5HL8N1m5D3NdXejP": "wSOL (Token-2022)",

  // Stablecoins
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC",
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "USDT",
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": "PYUSD",
  "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH": "USDG",
  DEkqHyPN7GMRJ5cArtQFAWefqbZb33Hyf6s5iCwjEonT: "USDe",
  USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA: "USDS",
  HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr: "EURC",
  "9zNQRsGLjNKwCUU5Gq5LR8beUCPzQMVMqKAi3SSZh54u": "FDUSD",

  // Liquid staking tokens
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: "JitoSOL",
  jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v: "JupSOL",
  Dso1bDeDjCQxTrWHqUUi63oBvV7Mdm6WaobLbQ7gnPQ: "dSOL",
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: "mSOL",
  "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm": "INF",
  vSoLxydx6akxyMD9XEcPvGYNGq6Nn66oqVb3UkGkei7: "vSOL",
  "7Q2afV64in6N6SeZsAAB81TJzwDoD6zpqmHkzi9Dcavn": "JSOL",
  bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1: "bSOL",
  he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A: "hSOL",
  "7dHbWXmci3dT8UFYWYZweBLXgycu7Y3iL6trKn1Y7ARj": "stSOL",
  BonK1YhkXEGLZzwtcvRTip3gAL9nCeQD7ppZBLXhtTs: "bonkSOL",
  Comp4ssDzXcLeu2MnLuGNNFC4cmLPMng8qWHPvzAMU1h: "compassSOL",
};

/**
 * Names and symbols of Protected tokens that scams copy. A holding whose symbol or name
 * matches one of these (but whose mint isn't on the allowlist) is Scam.
 * Matching ignores case, spaces and punctuation. Terms shorter than 4 characters, and
 * entries marked `exactOnly`, must match the whole symbol or name; longer terms also
 * match as words inside a name ("Official Tether Bridge").
 */
export const IMITATION_TARGETS: readonly { shownAs: string; terms: readonly string[]; exactOnly?: boolean }[] = [
  { shownAs: "SOL", terms: ["SOL", "WSOL", "Solana", "Wrapped SOL"], exactOnly: true },
  { shownAs: "USDC", terms: ["USDC", "USD Coin"] },
  { shownAs: "USDT", terms: ["USDT", "Tether", "Tether USD"] },
  { shownAs: "PYUSD", terms: ["PYUSD", "PayPal USD"] },
  { shownAs: "USDG", terms: ["USDG", "Global Dollar"] },
  { shownAs: "USDe", terms: ["USDe", "Ethena USDe"] },
  { shownAs: "USDS", terms: ["USDS"] },
  { shownAs: "EURC", terms: ["EURC", "Euro Coin"] },
  { shownAs: "FDUSD", terms: ["FDUSD", "First Digital USD"] },
  { shownAs: "JitoSOL", terms: ["JitoSOL", "Jito Staked SOL"] },
  { shownAs: "JupSOL", terms: ["JupSOL", "Jupiter Staked SOL"] },
  { shownAs: "dSOL", terms: ["dSOL", "Drift Staked SOL"] },
  { shownAs: "mSOL", terms: ["mSOL", "Marinade staked SOL"] },
  { shownAs: "INF", terms: ["INF", "Sanctum Infinity"] },
  { shownAs: "vSOL", terms: ["vSOL", "The Vault"] },
  { shownAs: "JSOL", terms: ["JSOL", "JPOOL Solana Token"] },
  { shownAs: "bSOL", terms: ["bSOL", "BlazeStake Staked SOL"] },
  { shownAs: "hSOL", terms: ["hSOL", "Helius Staked SOL"] },
  { shownAs: "stSOL", terms: ["stSOL", "Lido Staked SOL"] },
  { shownAs: "bonkSOL", terms: ["bonkSOL", "bonk staked SOL"] },
  { shownAs: "compassSOL", terms: ["compassSOL", "Compass SOL"] },
];

/** Words that mark a "claim your prize" scam airdrop when they start a word in a name or symbol. */
export const SCAM_WORDS: readonly string[] = ["claim", "airdrop", "giveaway", "redeem", "voucher"];

/** Top-level domains that make a name or symbol count as carrying a link (besides http:// and www.). */
export const LINK_DOMAINS: readonly string[] = [
  "com", "net", "org", "io", "xyz", "app", "fun", "site", "online", "live", "top", "me", "co", "cc", "gg",
  "ai", "so", "vip", "pro", "info", "link", "click", "lol", "finance", "claims", "gift", "win", "example",
];

/** Cut-offs for the Category rules, the Junk pile and fees. */
export const CATEGORY_RULES = {
  /** Freeze authority on AND a GeckoTerminal trust score below this makes a token Scam. */
  scamGtScoreBelow: 20,
  /** Top-pool liquidity below this (USD) makes a token Dead. */
  deadLiquidityBelowUsd: 500,
  /** No trade for this many days makes a token Dead. */
  deadNoTradeDays: 30,
  /** Real sale value above this (USD) makes a holding Worth keeping. */
  keepAboveUsd: 50,
  /** The Junk pile is shown only when it would hold at least this many holdings. */
  junkPileMinimum: 3,
  /** The priority fee offered is this percentile of recent fees for the accounts a transaction writes. */
  priorityFeePercentile: 75,
  /** Priority fee cap per transaction, in lamports (0.0001 SOL). */
  priorityFeeCapLamports: 100_000n,
  /** Base network fee per signature, in lamports. */
  baseFeeLamports: 5_000n,
  /**
   * Burn & reclaim pairs that share one transaction, for estimating each holding's share
   * of its fees (a conservative guess; the real packing comes from the transaction size limit).
   */
  burnsPerTransactionEstimate: 8n,
  /** A price impact at or above this fraction is mentioned in the reason line (never changes the Action). */
  priceImpactNoteFrom: 0.05,
} as const;

/** Cut-offs for how cards are quoted and shown. */
export const CARD_RULES = {
  /** Cards past the one on screen whose quotes are fetched early, so the next swipe rarely waits. */
  quotesAhead: 3,
  /** A market price × balance below this (USD) reads "less than $0.01" in the reason line. */
  smallestUsdShown: 0.01,
} as const;

/**
 * Compute unit limits. Every transaction is simulated before signing and its limit is then set
 * to what the simulation used plus a margin, which also lowers the priority fee. Until then:
 * Burn & reclaim and Close get generous per-instruction upper bounds (Token burns and closes use
 * a few hundred units since p-token; Token-2022 a few thousand), and a Sell gets the maximum,
 * since Jupiter's route can cost anything (Jupiter's own recipe: simulate at the maximum, then
 * use 1.2 times what it took).
 */
export const COMPUTE_UNITS = {
  /** The two compute-budget instructions. */
  budget: 300,
  /** Each Token program instruction. */
  token: 5_000,
  /** Each Token-2022 instruction (burn, close, or moving withheld fees). */
  token2022: 12_000,
  /** A Sell before simulation, and the most any transaction may ask for. */
  max: 1_400_000,
  /** The limit after simulation: what it used times this. */
  simulationMargin: 1.2,
} as const;
