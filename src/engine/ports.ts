import type { PlannedTransaction } from "./transactions";

/**
 * The ports through which the cleanup engine reads the outside world.
 * Real adapters (RPC, Coingecko, Jupiter) and fixture adapters (demo mode, tests)
 * both implement these. The engine never imports an adapter.
 */

/** A base58 Solana address (wallet, mint or token account). */
export type Address = string;

export type TokenProgram = "token" | "token-2022";

/** Token-2022 extensions that change what Dustwipe may do with a holding. */
export interface TokenExtensions {
  /** Transfer fee extension; `withheldAmount` is the fee withheld in this account (base units). */
  transferFee?: { withheldAmount: bigint };
  /** Transfers call a hook program; such holdings cannot be sold. */
  transferHook?: boolean;
  /** Cannot be sold, but can still be burned and closed. */
  nonTransferable?: boolean;
  /**
   * Rules that make closing this account fail even when it is empty
   * (e.g. confidential balances, a close authority other than the owner, an extension
   * Dustwipe doesn't know). A withheld transfer fee is not one: it is moved to the mint first.
   */
  closeBlockers?: string[];
  /**
   * Rules that make burning this token fail (e.g. a paused mint, a closed mint,
   * permissioned burns). They don't stop an empty account from being closed.
   */
  burnBlockers?: string[];
}

/** One token account owned by the wallet, as read from the chain. */
export interface TokenAccount {
  /** The token account's own address. */
  address: Address;
  mint: Address;
  /** Balance in base units. */
  amount: bigint;
  decimals: number;
  program: TokenProgram;
  /** The account's actual lamport balance (its Rent). */
  rentLamports: bigint;
  frozen: boolean;
  extensions: TokenExtensions;
  /** Signals that the mint is an NFT rather than a fungible token. */
  nft: { supply?: bigint; hasCollectionOrEditionMetadata?: boolean };
}

export interface WalletReader {
  getTokenAccounts(owner: Address): Promise<TokenAccount[]>;
}

/** GeckoTerminal token info and security data for one mint. */
export interface TokenInfo {
  mint: Address;
  name: string;
  symbol: string;
  imageUrl?: string;
  /** GeckoTerminal trust score, 0-100. */
  gtScore?: number;
  /**
   * Honeypot flag as GeckoTerminal reports it. The API documents `true` / `false` / `"unknown"`;
   * `"yes"` / `"no"` are accepted too. On Solana it is usually `"unknown"`.
   */
  isHoneypot?: boolean | "yes" | "no" | "unknown";
  /** Whether the mint still has a freeze authority; undefined when unknown. */
  freezeAuthority?: boolean;
  mintAuthority?: boolean;
  websites?: string[];
}

/** An onchain USD price for one mint, with the time of its last trade when known. */
export interface TokenPrice {
  priceUsd: number;
  /** ISO 8601 time of the token's most recent trade in any pool. */
  lastTradeAt?: string;
}

export interface Pool {
  address: Address;
  name: string;
  liquidityUsd: number;
  volume24hUsd?: number;
  /** ISO 8601 time of this pool's most recent trade. */
  lastTradeAt?: string;
}

export interface Trade {
  /** ISO 8601 timestamp of the trade. */
  at: string;
  volumeUsd: number;
}

export interface Holder {
  address: Address;
  /** Share of supply, 0-100. */
  percentage: number;
}

export interface MarketData {
  /**
   * Onchain USD prices, batched (the adapter splits into calls of up to 100 mints).
   * Includes tokens whose pools have been idle, so the last trade time is known.
   * Mints with no price map to null or are missing.
   */
  getTokenPrices(mints: Address[]): Promise<Record<Address, TokenPrice | null>>;
  /** Token info and security data; null when GeckoTerminal has no data for the mint. */
  getTokenInfo(mint: Address): Promise<TokenInfo | null>;
  /** Each mint's most liquid pool, batched; null or missing when the token has no pool. */
  getTopPools(mints: Address[]): Promise<Record<Address, Pool | null>>;
  /**
   * Trades in the last 30 days, newest first. Only asked for when no last trade time
   * is known from the batched calls.
   */
  getRecentTrades(mint: Address): Promise<Trade[]>;
  /** Optional: top holders. */
  getTopHolders?(mint: Address): Promise<Holder[]>;
  getSolUsdPrice(): Promise<number>;
}

/** A serialisable Solana instruction, as returned by Jupiter `/build`. */
export interface InstructionData {
  programId: Address;
  accounts: { pubkey: Address; isSigner: boolean; isWritable: boolean }[];
  /** Base64-encoded instruction data. */
  data: string;
}

/**
 * A quote and instructions for selling a whole holding to SOL, from Jupiter Swap V2 `/build`
 * (ADR 0001). `/build` charges no swap fee, so the only costs of selling are the network
 * and priority fees of the transaction itself.
 */
export interface SellQuote {
  inputMint: Address;
  inAmount: bigint;
  /** SOL received, in lamports (Jupiter's `outAmount`, already net of exchange fees). */
  outLamports: bigint;
  /** The least SOL received after slippage, in lamports (`otherAmountThreshold`). */
  minOutLamports: bigint;
  /** How far below the market price the sale goes, as a fraction: 0.08 for 8%. */
  priceImpact: number;
  /** The compute unit price instruction (`/build` never sets the limit). */
  computeBudgetInstructions: InstructionData[];
  setupInstructions: InstructionData[];
  swapInstruction: InstructionData;
  cleanupInstruction?: InstructionData;
  otherInstructions: InstructionData[];
  /** Address lookup tables the swap uses, already resolved: table address -> its addresses. */
  addressLookupTables: Record<Address, Address[]>;
}

export interface SwapQuoter {
  /**
   * Quote selling `amount` of `mint` for SOL; null when no route exists.
   * Throws when Jupiter can't answer right now (rate limit, outage): that is never "no route".
   */
  quoteSellAll(request: {
    owner: Address;
    mint: Address;
    amount: bigint;
    /** Skip any cache: the quote is about to be signed, and quotes go stale within seconds. */
    fresh?: boolean;
  }): Promise<SellQuote | null>;
}

export interface PriorityFees {
  /**
   * Recent prioritization fees (`getRecentPrioritizationFees`) for transactions that write
   * any of these accounts: one value per recent slot, in micro-lamports per compute unit.
   */
  getRecentPrioritizationFees(writableAccounts: Address[]): Promise<number[]>;
}

/**
 * What carrying out a plan needs from the chain once the engine has built the transactions:
 * simulate them, then sign, send and confirm them. Implemented over the RPC and the connected
 * wallet (adapters/rpc/chain), and by demo mode, where signing is simulated (adapters/fixture/chain).
 */
export type SendOutcome =
  | { status: "done"; signature: string }
  /** `error` is Solana's error, for `explainFailure`; `reason` is already in plain language. */
  | { status: "failed"; signature?: string; error?: unknown; reason?: string }
  /** A close held back because a sale it follows didn't land (see `closesAfterFailedSales`). */
  | { status: "not-sent" };

export interface Simulation {
  /** Null when it would succeed, else Solana's error (for `explainFailure`). */
  error: unknown;
  /** Compute units it used, for its compute unit limit; undefined when not reported. */
  unitsConsumed?: number;
}

export interface Chain {
  /** True in demo mode: nothing is really signed or sent, and the screens say so. */
  demo?: boolean;
  /**
   * Simulates each transaction as the owner would send it, without signing (signatures not
   * checked, latest blockhash swapped in). One entry per transaction.
   */
  simulate(owner: Address, transactions: PlannedTransaction[]): Promise<Simulation[]>;
  /**
   * Asks the wallet to approve every transaction at once (one prompt per transaction when the
   * wallet can't sign several), sends and confirms them; transactions marked `afterSale` are
   * sent once the others have landed, and only when every sale they follow landed: the rest
   * (`closesAfterFailedSales`) come back "not-sent". A transaction whose blockhash expired before it landed
   * is rebuilt and approved again, once.
   */
  signAndSend(owner: Address, transactions: PlannedTransaction[]): Promise<SendOutcome[]>;
  /** Wallet prompts that approving this many transactions takes. */
  promptsFor(transactions: number): number;
  /** Where to look a transaction up; undefined when nothing was really sent (demo). */
  explorerUrl(signature: string): string | undefined;
}
