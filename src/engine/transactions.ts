/**
 * Stage 3 of the cleanup engine: a reviewed Queue -> unsigned, packed, labelled transactions.
 *
 * Token and compute-budget instructions are encoded here by hand (they are tiny and fixed), and a
 * Sell's swap comes from Jupiter `/build` through the SwapQuoter port, so the engine stays free of
 * any Solana library. The shells compile them into real transactions, simulate (which sets each
 * compute unit limit, see `withSimulatedComputeUnits`), sign and send.
 */
import type {
  Address,
  InstructionData,
  PriorityFees,
  SellQuote,
  SwapQuoter,
  TokenExtensions,
  TokenProgram,
} from "./ports";
import type { Card, Review } from "./index";
import { CATEGORY_RULES, COMPUTE_UNITS } from "./config";

export interface PlannedTransaction {
  kind: "sell" | "burn-and-close";
  /** Human-readable label, e.g. "Sell BONK" or "Burn & reclaim 12 tokens". */
  label: string;
  /** The token accounts this transaction sells, burns or closes, in instruction order. */
  holdings: Address[];
  /**
   * Closes accounts that Sells in this same plan empty (when a Sell's route left no room for its
   * close). It can't succeed, or be simulated, until those Sells have landed: send it after them.
   */
  afterSale?: boolean;
  instructions: InstructionData[];
  /** Address lookup tables the transaction uses (a Sell's route), resolved: table -> its addresses. */
  addressLookupTables: Record<Address, Address[]>;
  /**
   * The configured percentile of recent priority fees for the accounts this transaction writes,
   * in micro-lamports per compute unit, before the cap. Kept to re-price it after simulation.
   */
  recentPriorityFee: bigint;
  /** Expected network fee for this transaction (base fee + priority fee), in lamports. */
  feeLamports: bigint;
}

/** Holdings the plan leaves out, with a plain-language reason. */
export interface LeftOut {
  accounts: Address[];
  reason: string;
}

export interface TransactionPlan {
  transactions: PlannedTransaction[];
  /** Holdings that can't be included right now (e.g. a Sell nobody will buy any more). */
  leftOut: LeftOut[];
}

export interface BuildTransactionsInput {
  owner: Address;
  review: Review;
  /** Recent priority fees, for the fee each transaction offers. */
  fees: PriorityFees;
  /** Fresh Jupiter `/build` quotes for the Sells: the ones on the cards are too old to sign. */
  quoter: SwapQuoter;
  /**
   * Only these token accounts ("Retry failed": the holdings of the transactions that failed).
   * Defaults to everything in the review.
   */
  only?: readonly Address[];
  /**
   * Sold holdings whose account is still open: their Sell landed but the close sent after it
   * failed. They are only closed, never sold again (see `retryOf`).
   */
  sold?: readonly Address[];
}

/** A transaction that was sent, and whether it landed. */
export interface SentTransaction {
  transaction: PlannedTransaction;
  status: TransactionStatus;
}

/** "done": it landed; "failed": it didn't, or wasn't sent. */
export type TransactionStatus = "done" | "failed";

/**
 * What "Retry failed" rebuilds: the holdings of the transactions that failed, and among them the
 * sold holdings whose Sell landed but whose close after the sale didn't (they are only closed).
 */
export function retryOf(results: readonly SentTransaction[]): Required<Pick<BuildTransactionsInput, "only" | "sold">> {
  const failed = results.filter((result) => result.status === "failed");
  const landedSales = new Set(
    results.filter((r) => r.status === "done" && r.transaction.kind === "sell").flatMap((r) => r.transaction.holdings),
  );
  const only = [...new Set(failed.flatMap((result) => result.transaction.holdings))];
  const sold = [
    ...new Set(
      failed.filter((r) => r.transaction.afterSale).flatMap((r) => r.transaction.holdings.filter((h) => landedSales.has(h))),
    ),
  ];
  return { only, sold };
}

const PROGRAM_IDS: Record<TokenProgram, Address> = {
  token: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "token-2022": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
};
const COMPUTE_BUDGET_PROGRAM: Address = "ComputeBudget111111111111111111111111111111";

/**
 * The transactions that carry out a review: each Sell on its own (a fresh Jupiter swap with the
 * holding's close), then Burn & reclaim and Close packed into as few transactions as fit. Frozen
 * and blocked holdings are never included, Scam holdings and holdings whose rules block transfers
 * are never sold, and the whole plan passes the safety rule or this throws.
 */
export async function buildTransactions({ owner, review, fees, quoter, only, sold = [] }: BuildTransactionsInput): Promise<TransactionPlan> {
  const included = (account: Address) => !only || only.includes(account);
  const leftOut: LeftOut[] = [];
  const sells: PlannedTransaction[] = [];
  const closeAfterSale: Removal[] = [];
  const toSell = review.sell.items.filter(({ account }) => included(account) && !sold.includes(account));
  const soldStillOpen = review.sell.items.filter(({ account }) => included(account) && sold.includes(account));
  // One at a time: Jupiter rate-limits bursts.
  for (const { card } of toSell) {
    const sell = await sellTransaction(owner, card, quoter, fees);
    if ("reason" in sell) {
      leftOut.push({ accounts: [card.account], reason: sell.reason });
      continue;
    }
    sells.push(sell.transaction);
    if (sell.closeLater) closeAfterSale.push(sell.closeLater);
  }
  // A Sell's unwrap already closes the owner's wrapped-SOL account; closing it again would fail.
  const closedBySells = new Set(sells.flatMap((tx) => tx.instructions.filter(isCloseAccount).map((ix) => ix.accounts[0].pubkey)));
  const removals: Removal[] = [
    // Their sale has landed, so these closes can be checked and sent straight away.
    ...soldStillOpen.map(({ card }) => closeSold(owner, card)),
    ...review.burnAndReclaim.items.filter(({ card }) => included(card.account) && canBurnAndClose(card)).map(
      ({ card }): Removal => ({
        kind: "burn",
        account: card.account,
        instructions: [...harvestFees(card), ...burnAndClose(owner, card)],
      }),
    ),
    ...review.close.accounts
      .filter((empty) => included(empty.account) && !empty.extensions.closeBlockers?.length && !closedBySells.has(empty.account))
      .map(
        (empty): Removal => ({
          kind: "close",
          account: empty.account,
          instructions: [...harvestFees(empty), closeAccount(owner, empty.account, empty.program)],
        }),
      ),
  ];
  const batches = await Promise.all(pack(owner, removals).map((batch) => batchTransaction(owner, batch, fees)));
  const afterSale = await Promise.all(
    pack(owner, closeAfterSale).map(async (batch) => ({ ...(await batchTransaction(owner, batch, fees)), afterSale: true })),
  );
  const plan = { transactions: [...sells, ...batches, ...afterSale], leftOut };
  assertSafePlan(owner, plan);
  return plan;
}

/**
 * The plan with each transaction's compute unit limit set from its simulation: what it used
 * times the margin, never above the maximum, and its priority fee re-priced for the new limit.
 * `unitsConsumed` lines up with `plan.transactions`; a transaction without a figure is unchanged.
 */
export function withSimulatedComputeUnits(plan: TransactionPlan, unitsConsumed: readonly (number | undefined)[]): TransactionPlan {
  return {
    ...plan,
    transactions: plan.transactions.map((tx, i) => {
      const used = unitsConsumed[i];
      if (used === undefined || !(used > 0)) return tx;
      const units = Math.min(COMPUTE_UNITS.max, Math.ceil(used * COMPUTE_UNITS.simulationMargin));
      return { ...tx, ...budgeted(withoutComputeBudget(tx.instructions), units, tx.recentPriorityFee) };
    }),
  };
}

async function batchTransaction(owner: Address, removals: Removal[], fees: PriorityFees): Promise<PlannedTransaction> {
  const instructions = removals.flatMap((r) => r.instructions);
  const recentPriorityFee = percentile(await fees.getRecentPrioritizationFees(writableAccounts(owner, instructions)));
  return {
    kind: "burn-and-close",
    label: label(removals),
    holdings: removals.map((r) => r.account),
    addressLookupTables: {},
    recentPriorityFee,
    ...budgeted(instructions, computeUnits(instructions), recentPriorityFee),
  };
}

/** Instructions with the compute-budget settings in front, and the fee they come to. */
function budgeted(instructions: InstructionData[], units: number, recentPriorityFee: bigint) {
  const microLamports = cappedPrice(recentPriorityFee, units);
  return {
    instructions: withComputeBudget(instructions, { units, microLamports }),
    feeLamports: CATEGORY_RULES.baseFeeLamports + priorityFeeLamports(microLamports, units),
  };
}

/** Why a Sell can't go ahead now, in plain language. */
interface NoSale {
  reason: string;
}

/**
 * One Sell, assembled from a fresh Jupiter `/build` quote (ADR 0001): the swap's setup, the swap,
 * then the holding's own close (rent back to the owner), then Jupiter's unwrap of the SOL. When
 * the route leaves no room for the close, it is handed back to be closed after the sale.
 * Jupiter's compute-unit price is replaced by Dustwipe's own priority fee.
 */
async function sellTransaction(
  owner: Address,
  card: Card,
  quoter: SwapQuoter,
  fees: PriorityFees,
): Promise<{ transaction: PlannedTransaction; closeLater?: Removal } | NoSale> {
  const blocked = whyNeverSold(card);
  if (blocked) return { reason: blocked };
  let quote: SellQuote | null;
  try {
    quote = await quoter.quoteSellAll({ owner, mint: card.mint, amount: card.amount, fresh: true });
  } catch {
    return { reason: "Couldn't get a sale price just now, so nothing was sold. Try again in a moment." };
  }
  if (!quote) return { reason: "Nobody is buying this token right now, so it wasn't sold. You can burn it instead." };
  if (quote.inAmount !== card.amount) return { reason: BALANCE_CHANGED };
  // Jupiter always sells from the wallet's associated account for the mint; a holding kept in
  // another account isn't touched by its swap, so the sale would fail.
  if (!quote.swapInstruction.accounts.some(({ pubkey }) => pubkey === card.account)) {
    return { reason: "This token sits in an account the exchange can't sell from, so it wasn't sold. You can burn it instead." };
  }

  const close = closeSold(owner, card);
  const swap = [...quote.setupInstructions, quote.swapInstruction];
  const after = [...(quote.cleanupInstruction ? [quote.cleanupInstruction] : []), ...quote.otherInstructions];
  const withClose = [...swap, ...close.instructions, ...after];
  // The close adds only a few bytes, but a long route can use up the whole transaction.
  const closeFits = transactionSize(owner, withComputeBudget(withClose), quote.addressLookupTables).bytes <= MAX_TRANSACTION_BYTES;
  const instructions = closeFits ? withClose : [...swap, ...after];
  const recentPriorityFee = percentile(await fees.getRecentPrioritizationFees(writableAccounts(owner, instructions)));
  const transaction: PlannedTransaction = {
    kind: "sell",
    label: `Sell ${card.symbol}`,
    holdings: [card.account],
    addressLookupTables: quote.addressLookupTables,
    recentPriorityFee,
    ...budgeted(instructions, COMPUTE_UNITS.max, recentPriorityFee),
  };
  try {
    assertSafePlan(owner, { transactions: [transaction] });
  } catch (error) {
    if (!(error instanceof UnsafePlanError)) throw error;
    return { reason: "The sale Jupiter offered didn't pass Dustwipe's safety check, so it wasn't sold." };
  }
  return closeFits ? { transaction } : { transaction, closeLater: close };
}

/** A sold holding's account closed, its rent back to the owner. */
function closeSold(owner: Address, card: Card): Removal {
  return { kind: "sold", account: card.account, instructions: [...harvestFees(card), closeAccount(owner, card.account, card.program)] };
}

/** Scam holdings are never sold; nor are holdings whose token rules block transfers. */
function whyNeverSold(card: Card): string | undefined {
  if (card.keepOnly) return card.keepOnly.message;
  if (card.category?.name === "scam") return "Selling disabled for your safety.";
  if (card.extensions.transferHook || card.extensions.nonTransferable) {
    return "This token's rules stop anyone from selling it, so it can only be burned.";
  }
  return undefined;
}

const BALANCE_CHANGED = "The balance changed since Dustwipe read your wallet. Try again to use the new balance.";

interface ComputeBudget {
  units: number;
  microLamports: bigint;
}

/** Room for the compute-budget settings while packing; their values don't change the size. */
const PLACEHOLDER_BUDGET: ComputeBudget = { units: 0, microLamports: 0n };

function withComputeBudget(instructions: InstructionData[], budget = PLACEHOLDER_BUDGET): InstructionData[] {
  return [setComputeUnitLimit(budget.units), setComputeUnitPrice(budget.microLamports), ...instructions];
}

function withoutComputeBudget(instructions: InstructionData[]): InstructionData[] {
  return instructions.filter((ix) => ix.programId !== COMPUTE_BUDGET_PROGRAM);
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

/** The configured percentile (nearest rank) of recent fees, in micro-lamports per compute unit. */
function percentile(recent: readonly number[]): bigint {
  const sorted = [...recent].sort((a, b) => a - b);
  const rank = Math.ceil((CATEGORY_RULES.priorityFeePercentile / 100) * sorted.length);
  return sorted.length ? BigInt(Math.floor(sorted[Math.max(0, rank - 1)])) : 0n;
}

/** The price to offer per compute unit, capped so the whole priority fee stays within the per-transaction cap. */
function cappedPrice(price: bigint, units: number): bigint {
  const cap = (CATEGORY_RULES.priorityFeeCapLamports * MICRO_LAMPORTS_PER_LAMPORT) / BigInt(units);
  return price < cap ? price : cap;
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

function fits(owner: Address, instructions: InstructionData[]): boolean {
  const { bytes, accounts } = transactionSize(owner, instructions);
  return bytes <= MAX_TRANSACTION_BYTES && accounts <= MAX_ACCOUNT_LOCKS;
}

/**
 * The size of these instructions compiled into a v0 transaction signed by the owner alone, and
 * the accounts it locks, worked out the way the wire format lays it out. Like web3.js, accounts
 * that sign or are called as programs stay in the message; others are loaded from the first
 * lookup table that has them.
 */
function transactionSize(
  owner: Address,
  instructions: InstructionData[],
  lookupTables: Record<Address, Address[]> = {},
): { bytes: number; accounts: number } {
  const keys = new Map<Address, { writable: boolean; static: boolean }>([[owner, { writable: true, static: true }]]);
  const add = (pubkey: Address, writable: boolean, mustBeStatic: boolean) => {
    const seen = keys.get(pubkey);
    keys.set(pubkey, { writable: Boolean(seen?.writable) || writable, static: Boolean(seen?.static) || mustBeStatic });
  };
  for (const ix of instructions) {
    add(ix.programId, false, true);
    for (const { pubkey, isSigner, isWritable } of ix.accounts) add(pubkey, isWritable, isSigner);
  }
  let staticKeys = 0;
  const loaded = new Map<Address, { writable: number; readonly: number }>();
  for (const [pubkey, { writable, static: mustBeStatic }] of keys) {
    const table = mustBeStatic ? undefined : Object.keys(lookupTables).find((t) => lookupTables[t].includes(pubkey));
    if (!table) {
      staticKeys++;
      continue;
    }
    const counts = loaded.get(table) ?? { writable: 0, readonly: 0 };
    if (writable) counts.writable++;
    else counts.readonly++;
    loaded.set(table, counts);
  }
  let bytes =
    compactLength(1) + 64 + // one signature
    1 + // version prefix
    3 + // header
    compactLength(staticKeys) + 32 * staticKeys +
    32 + // recent blockhash
    compactLength(instructions.length) +
    compactLength(loaded.size);
  for (const ix of instructions) {
    const dataLength = base64Length(ix.data);
    bytes += 1 + compactLength(ix.accounts.length) + ix.accounts.length + compactLength(dataLength) + dataLength;
  }
  for (const { writable, readonly } of loaded.values()) {
    bytes += 32 + compactLength(writable) + writable + compactLength(readonly) + readonly;
  }
  return { bytes, accounts: keys.size };
}

/** Bytes a compact-u16 length prefix takes. */
function compactLength(n: number): number {
  return n < 0x80 ? 1 : n < 0x4000 ? 2 : 3;
}

function base64Length(data: string): number {
  return (data.length / 4) * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
}

/** Frozen holdings and holdings whose token rules block burning or closing are never included. */
function canBurnAndClose(card: Card): boolean {
  return !card.keepOnly && !card.extensions.burnBlockers?.length && !card.extensions.closeBlockers?.length;
}

/**
 * One holding burned and closed, one empty account closed, or one sold holding's account closed
 * after its sale: the instructions stay together.
 */
interface Removal {
  kind: "burn" | "close" | "sold";
  account: Address;
  instructions: InstructionData[];
}

/** "Burn & reclaim 3 tokens, Close 2 empty accounts", or "Close 1 sold token's account". */
function label(removals: Removal[]): string {
  const count = (kind: Removal["kind"]) => removals.filter((r) => r.kind === kind).length;
  const [burned, closed, sold] = [count("burn"), count("close"), count("sold")];
  return [
    burned && `Burn & reclaim ${burned} ${burned === 1 ? "token" : "tokens"}`,
    closed && `Close ${closed} empty ${closed === 1 ? "account" : "accounts"}`,
    sold && `Close ${sold} sold ${sold === 1 ? "token's account" : "tokens' accounts"}`,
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

function isCloseAccount(ix: InstructionData): boolean {
  return (ix.programId === PROGRAM_IDS.token || ix.programId === PROGRAM_IDS["token-2022"]) && decode(ix.data)[0] === 9;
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
  0x1: BALANCE_CHANGED,
  0x4: "Someone else controls this account, so your wallet can't close it.",
  0xb: BALANCE_CHANGED,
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
      // The swap reports its exchanges' errors as its own: any of them means the sale didn't happen.
      if (tx.instructions[index]?.programId === JUPITER_PROGRAM) {
        const reason = custom === JUPITER_SLIPPAGE_EXCEEDED ? PRICE_MOVED : SALE_TURNED_DOWN;
        return account ? { account, reason } : { reason };
      }
      const reason =
        (custom !== undefined && TOKEN_ERRORS[custom]) ||
        (typeof detail === "string" && INSTRUCTION_ERRORS[detail]) ||
        GENERIC_FAILURE;
      return account ? { account, reason } : { reason };
    }
  }
  return { reason: GENERIC_FAILURE };
}

/** Jupiter's SlippageToleranceExceeded. */
const JUPITER_SLIPPAGE_EXCEEDED = 6001;
const PRICE_MOVED = "The price moved before this sale went through, so nothing was sold. Try again for a fresh price.";
const SALE_TURNED_DOWN = "The exchange turned this sale down, so nothing was sold. Try again, or burn it instead.";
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
 * burns and fee moves send nothing to anyone, SOL only ever moves to the owner, swaps spend only
 * the holding being sold and pay out only to the owner's own account, and nothing hands control
 * of an account to anyone else. Only instructions the engine understands pass; anything else is
 * refused. Run on every plan the engine builds, and again by the shells before signing.
 */
export function assertSafePlan(owner: Address, plan: Pick<TransactionPlan, "transactions">): void {
  for (const tx of plan.transactions) {
    const context = { owner, holdings: tx.holdings, ownAccounts: ownTokenAccounts(owner, tx.instructions) };
    for (const ix of tx.instructions) checkInstruction(context, ix);
  }
}

interface SafetyContext {
  owner: Address;
  /** The holdings this transaction is about: the only token accounts a swap may spend from. */
  holdings: readonly Address[];
  /**
   * Token accounts this transaction creates for the owner through the Associated Token Account
   * program, which only creates the wallet's own account for a mint: so they are the owner's.
   */
  ownAccounts: ReadonlySet<Address>;
}

function ownTokenAccounts(owner: Address, instructions: InstructionData[]): Set<Address> {
  return new Set(
    instructions.filter((ix) => isOwnAccountCreation(owner, ix)).map((ix) => ix.accounts[1].pubkey),
  );
}

/** Create / CreateIdempotent of the owner's own associated token account, paid by the owner. */
function isOwnAccountCreation(owner: Address, ix: InstructionData): boolean {
  if (ix.programId !== ASSOCIATED_TOKEN_PROGRAM) return false;
  const data = decode(ix.data);
  return (data.length === 0 || data[0] === 0 || data[0] === 1) && ix.accounts[0]?.pubkey === owner && ix.accounts[2]?.pubkey === owner;
}

function checkInstruction({ owner, holdings, ownAccounts }: SafetyContext, ix: InstructionData): void {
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
    if (isOwnAccountCreation(owner, ix)) return;
    throw new UnsafePlanError("an instruction would create a token account for someone else.");
  }
  if (ix.programId === JUPITER_PROGRAM) {
    const route = JUPITER_ROUTES[hex(data.slice(0, 8))];
    if (!route) throw new UnsafePlanError("it contains a kind of swap Dustwipe doesn't know.");
    if (key(route.authority) !== owner) throw new UnsafePlanError("a swap isn't authorised by the owner.");
    if (!holdings.includes(key(route.source)!)) throw new UnsafePlanError("a swap would spend tokens other than the holding being sold.");
    const destination = key(route.destination)!;
    if (!ownAccounts.has(destination)) throw new UnsafePlanError("a swap would send what it buys to someone else.");
    // An optional account Jupiter leaves out is passed as Jupiter's own program address.
    const absent = (i: number | undefined) => i === undefined || key(i) === undefined || key(i) === JUPITER_PROGRAM;
    if (!absent(route.alsoDestination) && key(route.alsoDestination!) !== destination) {
      throw new UnsafePlanError("a swap would send what it buys to someone else.");
    }
    if (!absent(route.platformFeeAccount)) {
      throw new UnsafePlanError("a swap would pay a fee to someone.");
    }
    const feeBps = route.feeBpsAt === "last" ? data[data.length - 1] : data[route.feeBpsAt] | (data[route.feeBpsAt + 1] << 8);
    if (feeBps !== 0) throw new UnsafePlanError("a swap would pay a fee to someone.");
    return;
  }
  throw new UnsafePlanError(`it calls a program Dustwipe doesn't know (${ix.programId}).`);
}

const JUPITER_PROGRAM: Address = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";

/** Where a Jupiter swap instruction keeps the accounts and arguments the safety rule checks. */
interface JupiterRoute {
  /** The signer whose tokens are spent. */
  authority: number;
  /** The token account spent from. */
  source: number;
  /** The token account the bought SOL (wrapped) goes to. */
  destination: number;
  /** An optional second destination account (absent: Jupiter's own address). */
  alsoDestination?: number;
  /** The optional account a platform fee would go to (absent: Jupiter's own address). */
  platformFeeAccount?: number;
  /** Byte offset of `platform_fee_bps` (u16), or "last" when it is the final byte (a u8). */
  feeBpsAt: number | "last";
}

/**
 * The exact-in swap instructions of Jupiter's aggregator (JUP6…), by Anchor discriminator, with
 * account positions from its on-chain IDL (read 2026-12-11). `/build` returns `route_v2` or
 * `shared_accounts_route_v2`; the v1 forms are accepted too. Exact-out, token-ledger and anything
 * else is refused.
 */
const JUPITER_ROUTES: Record<string, JupiterRoute> = {
  // route: token_program, user_transfer_authority, user_source, user_destination, destination?, destination_mint, platform_fee_account?, …
  // args: route_plan, in_amount u64, quoted_out_amount u64, slippage_bps u16, platform_fee_bps u8
  e517cb977ae3ad2a: { authority: 1, source: 2, destination: 3, alsoDestination: 4, platformFeeAccount: 6, feeBpsAt: "last" },
  // shared_accounts_route: token_program, program_authority, user_transfer_authority, source, program_source,
  // program_destination, destination, source_mint, destination_mint, platform_fee_account?, …; args end with platform_fee_bps u8
  c1209b3341d69c81: { authority: 2, source: 3, destination: 6, platformFeeAccount: 9, feeBpsAt: "last" },
  // route_v2: user_transfer_authority, user_source, user_destination, source_mint, destination_mint,
  // source_token_program, destination_token_program, destination?, …
  // args: in_amount u64, quoted_out_amount u64, slippage_bps u16, platform_fee_bps u16, …
  bb64facc31c4af14: { authority: 0, source: 1, destination: 2, alsoDestination: 7, feeBpsAt: 8 + 8 + 8 + 2 },
  // shared_accounts_route_v2: program_authority, user_transfer_authority, source, program_source,
  // program_destination, destination, …; args: id u8, in_amount u64, quoted_out_amount u64, slippage_bps u16, platform_fee_bps u16, …
  d19853937cfed8e9: { authority: 1, source: 2, destination: 5, feeBpsAt: 8 + 1 + 8 + 8 + 2 },
};

function hex(bytes: number[]): string {
  return bytes.map((b) => b.toString(16).padStart(2, "0")).join("");
}

function decode(base64: string): number[] {
  return Array.from(atob(base64), (char) => char.charCodeAt(0));
}
