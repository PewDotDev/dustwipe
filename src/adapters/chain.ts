/**
 * What the review and results screens need from the chain once the engine has built the
 * transactions: simulate them, then sign, send and confirm them. Implemented over the RPC and
 * the connected wallet (./rpc/chain), and by demo mode, where signing is simulated (./fixture/chain).
 */
import type { Address, PlannedTransaction } from "@/engine";

export type SendOutcome =
  | { status: "done"; signature: string }
  /** `error` is Solana's error, for `explainFailure`; `reason` is already in plain language. */
  | { status: "failed"; signature?: string; error?: unknown; reason?: string };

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
   * sent once the others have landed. A transaction whose blockhash expired before it landed
   * is rebuilt and approved again, once.
   */
  signAndSend(owner: Address, transactions: PlannedTransaction[]): Promise<SendOutcome[]>;
  /** Wallet prompts that approving this many transactions takes. */
  promptsFor(transactions: number): number;
  /** Where to look a transaction up; undefined when nothing was really sent (demo). */
  explorerUrl(signature: string): string | undefined;
}
