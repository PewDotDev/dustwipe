/**
 * Stage 3 of the cleanup engine: a reviewed Queue -> unsigned, packed, labelled transactions.
 *
 * Instructions are encoded here by hand (they are tiny and fixed), so the engine stays free of
 * any Solana library. The shells compile them into real transactions, simulate, sign and send.
 */
import type { Address, InstructionData, PriorityFees, TokenExtensions, TokenProgram } from "./ports";
import type { Card, Review } from "./index";
import { CATEGORY_RULES, COMPUTE_UNITS } from "./config";

export interface PlannedTransaction {
  kind: "sell" | "burn-and-close";
  /** Human-readable label, e.g. "Sell BONK" or "Burn & reclaim 12 tokens". */
  label: string;
  /** The token accounts this transaction sells, burns or closes, in instruction order. */
  holdings: Address[];
  /** False while this kind of transaction can't be sent yet: Sells, until they are built for real. */
  ready: boolean;
  instructions: InstructionData[];
  addressLookupTableAddresses: Address[];
  /** Expected network fee for this transaction (base fee + priority fee), in lamports. */
  feeLamports: bigint;
}

export interface TransactionPlan {
  transactions: PlannedTransaction[];
}

export interface BuildTransactionsInput {
  owner: Address;
  review: Review;
  /** Recent priority fees, for the fee each transaction offers. */
  fees: PriorityFees;
  /**
   * Only these token accounts ("Retry failed": the holdings of the transactions that failed).
   * Defaults to everything in the review.
   */
  only?: readonly Address[];
}

const PROGRAM_IDS: Record<TokenProgram, Address> = {
  token: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "token-2022": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
};
const COMPUTE_BUDGET_PROGRAM: Address = "ComputeBudget111111111111111111111111111111";

/**
 * The transactions that carry out a review: each Sell on its own, then Burn & reclaim and Close
 * packed into as few transactions as fit. Frozen and blocked holdings are never included, and
 * the whole plan passes the safety rule or this throws.
 */
export async function buildTransactions({ owner, review, fees, only }: BuildTransactionsInput): Promise<TransactionPlan> {
  const included = (account: Address) => !only || only.includes(account);
  const sells = review.sell.items.filter(({ account }) => included(account)).map(({ card }) => sellTransaction(owner, card));
  const removals: Removal[] = [
    ...review.burnAndReclaim.items.filter(({ card }) => included(card.account) && canBurnAndClose(card)).map(
      ({ card }): Removal => ({
        kind: "burn",
        account: card.account,
        instructions: [...harvestFees(card), ...burnAndClose(owner, card)],
      }),
    ),
    ...review.close.accounts.filter((empty) => included(empty.account) && !empty.extensions.closeBlockers?.length).map(
      (empty): Removal => ({
        kind: "close",
        account: empty.account,
        instructions: [...harvestFees(empty), closeAccount(owner, empty.account, empty.program)],
      }),
    ),
  ];
  const batches = pack(owner, removals);
  const plan = {
    transactions: [...sells, ...(await Promise.all(batches.map((batch) => batchTransaction(owner, batch, fees))))],
  };
  assertSafePlan(owner, plan);
  return plan;
}

async function batchTransaction(owner: Address, removals: Removal[], fees: PriorityFees): Promise<PlannedTransaction> {
  const instructions = removals.flatMap((r) => r.instructions);
  const units = computeUnits(instructions);
  const recent = await fees.getRecentPrioritizationFees(writableAccounts(owner, instructions));
  const microLamports = priorityFeePrice(recent, units);
  return {
    kind: "burn-and-close",
    label: label(removals),
    holdings: removals.map((r) => r.account),
    ready: true,
    instructions: withComputeBudget(instructions, { units, microLamports }),
    addressLookupTableAddresses: [],
    feeLamports: CATEGORY_RULES.baseFeeLamports + priorityFeeLamports(microLamports, units),
  };
}

interface ComputeBudget {
  units: number;
  microLamports: bigint;
}

/** Room for the compute-budget settings while packing; their values don't change the size. */
const PLACEHOLDER_BUDGET: ComputeBudget = { units: 0, microLamports: 0n };

function withComputeBudget(instructions: InstructionData[], budget = PLACEHOLDER_BUDGET): InstructionData[] {
  return [setComputeUnitLimit(budget.units), setComputeUnitPrice(budget.microLamports), ...instructions];
}

/**
 * A compute unit limit with room to spare for these instructions. Burns and closes cost little
 * (Token-2022 more than Token), so the limit, and with it the priority fee, stays small.
 */
function computeUnits(instructions: InstructionData[]): number {
  return instructions.reduce<number>(
    (units, ix) => units + (ix.programId === PROGRAM_IDS["token-2022"] ? COMPUTE_UNITS.token2022 : COMPUTE_UNITS.token),
    COMPUTE_UNITS.budget,
  );
}

/** The accounts a transaction writes, apart from the owner's wallet: what its priority fee competes over. */
function writableAccounts(owner: Address, instructions: InstructionData[]): Address[] {
  const accounts = new Set<Address>();
  for (const ix of instructions) {
    for (const { pubkey, isWritable } of ix.accounts) if (isWritable && pubkey !== owner) accounts.add(pubkey);
  }
  return [...accounts];
}

/**
 * The price to offer per compute unit: the configured percentile (nearest rank) of recent fees,
 * capped so the whole priority fee stays within the per-transaction cap.
 */
function priorityFeePrice(recent: readonly number[], units: number): bigint {
  const sorted = [...recent].sort((a, b) => a - b);
  const rank = Math.ceil((CATEGORY_RULES.priorityFeePercentile / 100) * sorted.length);
  const percentile = sorted.length ? BigInt(Math.floor(sorted[Math.max(0, rank - 1)])) : 0n;
  const cap = (CATEGORY_RULES.priorityFeeCapLamports * MICRO_LAMPORTS_PER_LAMPORT) / BigInt(units);
  return percentile < cap ? percentile : cap;
}

/** Solana's priority fee: ceil(price × compute unit limit / 1,000,000). */
function priorityFeeLamports(microLamports: bigint, units: number): bigint {
  return (microLamports * BigInt(units) + MICRO_LAMPORTS_PER_LAMPORT - 1n) / MICRO_LAMPORTS_PER_LAMPORT;
}

const MICRO_LAMPORTS_PER_LAMPORT = 1_000_000n;

/**
 * Greedy packing in order: each removal joins the current transaction while the compiled
 * transaction still fits the size limit and the account-lock limit, else starts the next one.
 */
function pack(owner: Address, removals: Removal[]): Removal[][] {
  const batches: Removal[][] = [];
  let current: Removal[] = [];
  for (const removal of removals) {
    const candidate = [...current, removal];
    if (current.length > 0 && !fits(owner, withComputeBudget(candidate.flatMap((r) => r.instructions)))) {
      batches.push(current);
      current = [removal];
    } else {
      current = candidate;
    }
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/** Legacy / v0 transactions: 1,280-byte IPv6 MTU less headers. */
const MAX_TRANSACTION_BYTES = 1232;
/** Accounts one transaction may lock. */
const MAX_ACCOUNT_LOCKS = 64;

/**
 * Whether these instructions, signed by the owner alone, compile into a v0 transaction (no
 * lookup tables) within the limits. The size is worked out the way the wire format lays it out.
 */
function fits(owner: Address, instructions: InstructionData[]): boolean {
  const keys = new Set<Address>([owner]);
  for (const ix of instructions) {
    keys.add(ix.programId);
    for (const { pubkey } of ix.accounts) keys.add(pubkey);
  }
  let size =
    compactLength(1) + 64 + // one signature
    1 + // version prefix
    3 + // header
    compactLength(keys.size) + 32 * keys.size +
    32 + // recent blockhash
    compactLength(instructions.length) +
    compactLength(0); // no address lookup tables
  for (const ix of instructions) {
    const dataLength = base64Length(ix.data);
    size += 1 + compactLength(ix.accounts.length) + ix.accounts.length + compactLength(dataLength) + dataLength;
  }
  return size <= MAX_TRANSACTION_BYTES && keys.size <= MAX_ACCOUNT_LOCKS;
}

/** Bytes a compact-u16 length prefix takes. */
function compactLength(n: number): number {
  return n < 0x80 ? 1 : n < 0x4000 ? 2 : 3;
}

function base64Length(data: string): number {
  return (data.length / 4) * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
}

/**
 * The seam for Sells. MOCKED until Sells are built: one transaction per Sell with no
 * instructions yet, costed at the base fee plus the priority fee cap, and not ready to send.
 */
function sellTransaction(owner: Address, card: Card): PlannedTransaction {
  void owner;
  return {
    kind: "sell",
    label: `Sell ${card.symbol}`,
    holdings: [card.account],
    ready: false,
    instructions: [],
    addressLookupTableAddresses: [],
    feeLamports: CATEGORY_RULES.baseFeeLamports + CATEGORY_RULES.priorityFeeCapLamports,
  };
}

/** Frozen holdings and holdings whose token rules block burning or closing are never included. */
function canBurnAndClose(card: Card): boolean {
  return !card.keepOnly && !card.extensions.burnBlockers?.length && !card.extensions.closeBlockers?.length;
}

/** One holding burned and closed, or one empty account closed: the instructions stay together. */
interface Removal {
  kind: "burn" | "close";
  account: Address;
  instructions: InstructionData[];
}

/** "Burn & reclaim 3 tokens, Close 2 empty accounts". */
function label(removals: Removal[]): string {
  const burned = removals.filter((r) => r.kind === "burn").length;
  const closed = removals.length - burned;
  return [
    burned && `Burn & reclaim ${burned} ${burned === 1 ? "token" : "tokens"}`,
    closed && `Close ${closed} empty ${closed === 1 ? "account" : "accounts"}`,
  ]
    .filter(Boolean)
    .join(", ");
}

/**
 * A Token-2022 account can't be closed while it holds withheld transfer fees. Anyone may move
 * them into the mint (HarvestWithheldTokensToMint), so that comes first. It sends nothing to anyone.
 */
function harvestFees({ account, mint, program, extensions }: {
  account: Address;
  mint: Address;
  program: TokenProgram;
  extensions: TokenExtensions;
}): InstructionData[] {
  if (program !== "token-2022" || !extensions.transferFee?.withheldAmount) return [];
  return [{ programId: PROGRAM_IDS[program], accounts: [writable(mint), writable(account)], data: encode([26, 4]) }];
}

function burnAndClose(owner: Address, card: Card): InstructionData[] {
  const programId = PROGRAM_IDS[card.program];
  return [
    {
      programId,
      accounts: [writable(card.account), writable(card.mint), signer(owner)],
      data: encode([15, ...u64(card.amount), card.decimals]),
    },
    closeAccount(owner, card.account, card.program),
  ];
}

function closeAccount(owner: Address, account: Address, program: TokenProgram): InstructionData {
  return {
    programId: PROGRAM_IDS[program],
    accounts: [writable(account), writable(owner), signer(owner)],
    data: encode([9]),
  };
}

function setComputeUnitLimit(units: number): InstructionData {
  return { programId: COMPUTE_BUDGET_PROGRAM, accounts: [], data: encode([2, ...u32(units)]) };
}

function setComputeUnitPrice(microLamports: bigint): InstructionData {
  return { programId: COMPUTE_BUDGET_PROGRAM, accounts: [], data: encode([3, ...u64(microLamports)]) };
}

const writable = (pubkey: Address) => ({ pubkey, isSigner: false, isWritable: true });
const signer = (pubkey: Address) => ({ pubkey, isSigner: true, isWritable: false });

function u64(value: bigint): number[] {
  return Array.from({ length: 8 }, (_, i) => Number((value >> BigInt(8 * i)) & 0xffn));
}

function u32(value: number): number[] {
  return Array.from({ length: 4 }, (_, i) => (value >>> (8 * i)) & 0xff);
}

function encode(bytes: number[]): string {
  return btoa(String.fromCharCode(...bytes));
}

// ---------------------------------------------------------------------------
// Explaining failures

export interface FailureExplanation {
  /** The token account whose step failed, when the error points at one. */
  account?: Address;
  /** One plain-language sentence. */
  reason: string;
}

/** Token / Token-2022 error codes (the `TokenError` order) and what they mean for the user. */
const TOKEN_ERRORS: Record<number, string> = {
  0x1: "The balance changed since Dustwipe read your wallet. Try again to use the new balance.",
  0x4: "Someone else controls this account, so your wallet can't close it.",
  0xb: "The balance changed since Dustwipe read your wallet. Try again to use the new balance.",
  0x11: "The token's creator froze this in your wallet, so it can't be removed.",
  0x23: "This token's creator collects fees that are still held in your account, and they couldn't be cleared.",
  0x43: "The token's creator has paused it, so it can't be burned right now.",
};

/**
 * A plain-language reason for a transaction that failed in simulation or on the network, from
 * the error Solana returned (`{"InstructionError":[index,{"Custom":n}]}`, `"InsufficientFundsForFee"`, …).
 */
export function explainFailure(tx: PlannedTransaction, error: unknown): FailureExplanation {
  if (typeof error === "string") return { reason: TRANSACTION_ERRORS[error] ?? GENERIC_FAILURE };
  if (error && typeof error === "object") {
    if ("InsufficientFundsForRent" in error) return { reason: TRANSACTION_ERRORS.InsufficientFundsForFee };
    if ("InstructionError" in error && Array.isArray(error.InstructionError)) {
      const [index, detail] = error.InstructionError as [number, unknown];
      const account = holdingAt(tx, index);
      const custom = detail && typeof detail === "object" && "Custom" in detail ? Number(detail.Custom) : undefined;
      const reason =
        (custom !== undefined && TOKEN_ERRORS[custom]) ||
        (typeof detail === "string" && INSTRUCTION_ERRORS[detail]) ||
        GENERIC_FAILURE;
      return account ? { account, reason } : { reason };
    }
  }
  return { reason: GENERIC_FAILURE };
}

const GENERIC_FAILURE = "The network turned this down. Nothing was removed, and you can try again.";
const TRANSACTION_ERRORS: Record<string, string> = {
  InsufficientFundsForFee: "Your wallet doesn't have enough SOL to pay the network fee.",
  AccountNotFound: "Your wallet doesn't have enough SOL to pay the network fee.",
  BlockhashNotFound: "It took too long to approve, so the network turned it away. Try again.",
  AlreadyProcessed: "This was already done.",
};
const INSTRUCTION_ERRORS: Record<string, string> = {
  ComputationalBudgetExceeded: "It needed more work from the network than Dustwipe allowed. Try again.",
  ProgramFailedToComplete: "It needed more work from the network than Dustwipe allowed. Try again.",
};

/** The holding whose step is at this instruction index, if any. */
function holdingAt(tx: PlannedTransaction, index: number): Address | undefined {
  const accounts = tx.instructions[index]?.accounts.map((a) => a.pubkey) ?? [];
  return tx.holdings.find((holding) => accounts.includes(holding));
}

// ---------------------------------------------------------------------------
// The safety rule

export class UnsafePlanError extends Error {
  constructor(message: string) {
    super(`Dustwipe refused to build this: ${message}`);
    this.name = "UnsafePlanError";
  }
}

const SYSTEM_PROGRAM: Address = "11111111111111111111111111111111";
const ASSOCIATED_TOKEN_PROGRAM: Address = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

/**
 * Throws unless every instruction keeps value with the owner: closes return rent to the owner,
 * burns and fee moves send nothing to anyone, SOL only ever moves to the owner, and nothing hands
 * control of an account to anyone else. Only instructions the engine understands pass; anything
 * else is refused. Run on every plan the engine builds, and again by the shells before signing.
 */
export function assertSafePlan(owner: Address, plan: TransactionPlan): void {
  for (const tx of plan.transactions) {
    for (const ix of tx.instructions) checkInstruction(owner, ix);
  }
}

function checkInstruction(owner: Address, ix: InstructionData): void {
  const data = decode(ix.data);
  const key = (i: number) => ix.accounts[i]?.pubkey;
  for (const { pubkey, isSigner } of ix.accounts) {
    if (isSigner && pubkey !== owner) throw new UnsafePlanError("an instruction needs someone else's signature.");
  }
  if (ix.programId === COMPUTE_BUDGET_PROGRAM) return;
  if (ix.programId === PROGRAM_IDS.token || ix.programId === PROGRAM_IDS["token-2022"]) {
    switch (data[0]) {
      case 8: // Burn
      case 15: // BurnChecked
        if (key(2) !== owner) throw new UnsafePlanError("a burn isn't authorised by the owner.");
        return;
      case 9: // CloseAccount
        if (key(1) !== owner) throw new UnsafePlanError("a close would send the rent to someone else.");
        return;
      case 17: // SyncNative: only updates a wrapped SOL balance
        return;
      case 26: // TransferFeeExtension
        if (ix.programId === PROGRAM_IDS["token-2022"] && data[1] === 4) return; // Harvest withheld fees to the mint
    }
    throw new UnsafePlanError(`a token instruction (${data[0]}) could move tokens or hand over control.`);
  }
  if (ix.programId === SYSTEM_PROGRAM) {
    if (data[0] === 2 && data[1] === 0 && data[2] === 0 && data[3] === 0 && key(1) === owner) return; // Transfer to self
    throw new UnsafePlanError("an instruction would send SOL to someone else.");
  }
  if (ix.programId === ASSOCIATED_TOKEN_PROGRAM) {
    // Create / CreateIdempotent of the owner's own token account.
    if ((data.length === 0 || data[0] === 0 || data[0] === 1) && key(0) === owner && key(2) === owner) return;
    throw new UnsafePlanError("an instruction would create a token account for someone else.");
  }
  throw new UnsafePlanError(`it calls a program Dustwipe doesn't know (${ix.programId}).`);
}

function decode(base64: string): number[] {
  return Array.from(atob(base64), (char) => char.charCodeAt(0));
}
