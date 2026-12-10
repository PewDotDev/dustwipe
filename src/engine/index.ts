/**
 * Dustwipe's cleanup engine: framework-free domain logic behind three stages.
 *
 *   1. wallet + market data -> cards      (buildCards)
 *   2. swipe / undo / change-how events -> the Queue  (startQueue, applyQueueEvent)
 *   3. Queue -> unsigned, labelled transactions        (buildTransactions)
 *
 * It reads the outside world only through the ports in ./ports.
 */
import type {
  Address,
  InstructionData,
  MarketData,
  SwapQuoter,
  TokenAccount,
  TokenExtensions,
  TokenProgram,
  WalletReader,
} from "./ports";

import { PROTECTED_MINTS } from "./config";

export type * from "./ports";

// ---------------------------------------------------------------------------
// Stage 1: wallet + market data -> cards

export interface Card {
  mint: Address;
  /** The holding's token account. */
  account: Address;
  name: string;
  symbol: string;
  imageUrl?: string;
  /** Balance in whole tokens, as an exact decimal string. */
  balance: string;
  program: TokenProgram;
  /** Token-2022 rules that change how this holding can be removed. */
  extensions: TokenExtensions;
  /** The account's actual lamport balance (its Rent). */
  rentLamports: bigint;
  /** Set when the only possible Action is Keep, with the line shown on the card. */
  keepOnly?: KeepOnly;
}

export interface KeepOnly {
  reason: "frozen" | "token-rules";
  message: string;
}

/** A holding Dustwipe saw and leaves alone without showing a card. */
export interface KeptHolding {
  mint: Address;
  account: Address;
  /** Balance in whole tokens, as an exact decimal string. */
  balance: string;
}

/** A token account with a zero balance: never a card, only closed for its Rent. */
export interface EmptyAccount {
  account: Address;
  mint: Address;
  program: TokenProgram;
  /** The account's actual lamport balance, returned when it is closed. */
  rentLamports: bigint;
}

export interface CleanupView {
  cards: Card[];
  /** Protected tokens: no card, counted under "Keep N". */
  protectedTokens: KeptHolding[];
  /** Empty accounts, for "Close N empty accounts". */
  emptyAccounts: EmptyAccount[];
}

export interface BuildCardsInput {
  owner: Address;
  wallet: WalletReader;
  market: MarketData;
  quoter?: SwapQuoter;
}

export async function buildCards({ owner, wallet, market }: BuildCardsInput): Promise<CleanupView> {
  const protectedTokens: KeptHolding[] = [];
  const emptyAccounts: EmptyAccount[] = [];
  const cardHoldings: TokenAccount[] = [];
  for (const account of await wallet.getTokenAccounts(owner)) {
    if (account.amount === 0n && !account.extensions.closeBlockers?.length) {
      emptyAccounts.push({
        account: account.address,
        mint: account.mint,
        program: account.program,
        rentLamports: account.rentLamports,
      });
      continue;
    }
    if (looksLikeNft(account)) continue;
    if (Object.hasOwn(PROTECTED_MINTS, account.mint)) {
      protectedTokens.push({
        mint: account.mint,
        account: account.address,
        balance: formatUnits(account.amount, account.decimals),
      });
      continue;
    }
    cardHoldings.push(account);
  }

  const cards = await Promise.all(
    cardHoldings.map(async (account): Promise<Card> => {
      const info = await market.getTokenInfo(account.mint);
      return {
        mint: account.mint,
        account: account.address,
        name: info?.name ?? account.mint,
        symbol: info?.symbol ?? account.mint,
        imageUrl: info?.imageUrl,
        balance: formatUnits(account.amount, account.decimals),
        program: account.program,
        extensions: account.extensions,
        rentLamports: account.rentLamports,
        keepOnly: keepOnly(account),
      };
    }),
  );
  return { cards, protectedTokens, emptyAccounts };
}

const FROZEN_MESSAGE =
  "The token's creator froze this in your wallet. Nothing can remove it, but it can't harm you.";

const TOKEN_RULES_MESSAGE = "This token's rules prevent closing its account";

/** Holdings with a balance that can't be burned and closed. (An empty account only needs closing.) */
function keepOnly({ frozen, extensions }: TokenAccount): KeepOnly | undefined {
  if (frozen) return { reason: "frozen", message: FROZEN_MESSAGE };
  if (extensions.closeBlockers?.length || extensions.burnBlockers?.length) {
    return { reason: "token-rules", message: TOKEN_RULES_MESSAGE };
  }
  return undefined;
}

/** NFTs never get a card (decimals 0 with supply of at most 1, collection/edition metadata, or a lone indivisible token). */
function looksLikeNft({ decimals, amount, nft }: TokenAccount): boolean {
  if (nft.hasCollectionOrEditionMetadata) return true;
  if (decimals !== 0) return false;
  return nft.supply === undefined ? amount === 1n : nft.supply <= 1n;
}

function formatUnits(amount: bigint, decimals: number): string {
  const digits = amount.toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

// ---------------------------------------------------------------------------
// Stage 2: swipe / undo / change-how events -> the Queue (not built yet)

export type QueueEvent =
  | { type: "remove"; mint: Address }
  | { type: "keep"; mint: Address }
  | { type: "undo" }
  | { type: "change-how"; mint: Address; action: "sell" | "burn-and-reclaim" | "keep" };

export interface QueueState {
  /** "X of N": cards decided so far. */
  decided: number;
  total: number;
  /** "Back so far", in lamports. */
  backSoFarLamports: bigint;
}

export function startQueue(view: CleanupView): QueueState {
  void view;
  throw new Error("Queue stage is not built yet");
}

export function applyQueueEvent(state: QueueState, event: QueueEvent): QueueState {
  void state;
  void event;
  throw new Error("Queue stage is not built yet");
}

// ---------------------------------------------------------------------------
// Stage 3: Queue -> unsigned, packed, labelled transactions (not built yet)

export interface PlannedTransaction {
  /** Human-readable label, e.g. "Sell BONK" or "Burn & reclaim 12 tokens". */
  label: string;
  instructions: InstructionData[];
  addressLookupTableAddresses: Address[];
}

export interface TransactionPlan {
  transactions: PlannedTransaction[];
}

export function buildTransactions(owner: Address, queue: QueueState): TransactionPlan {
  void owner;
  void queue;
  throw new Error("Transaction stage is not built yet");
}
