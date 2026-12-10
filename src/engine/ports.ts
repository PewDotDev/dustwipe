/**
 * The three ports through which the cleanup engine reads the outside world.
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

/** A quote and instructions for selling a whole holding to SOL (ADR 0001). */
export interface SellQuote {
  inputMint: Address;
  inAmount: bigint;
  /** SOL received, in lamports. */
  outLamports: bigint;
  /** Price impact as a fraction, e.g. 0.12 for 12%. */
  priceImpact: number;
  /** Swap fees, in lamports. */
  feeLamports: bigint;
  computeBudgetInstructions: InstructionData[];
  setupInstructions: InstructionData[];
  swapInstruction: InstructionData;
  cleanupInstruction?: InstructionData;
  addressLookupTableAddresses: Address[];
}

export interface SwapQuoter {
  /** Quote selling `amount` of `mint` for SOL; null when no route exists. */
  quoteSellAll(request: { owner: Address; mint: Address; amount: bigint }): Promise<SellQuote | null>;
}
