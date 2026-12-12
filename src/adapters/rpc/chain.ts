/**
 * The real chain: simulates through the RPC, signs with the connected wallet, sends and confirms
 * through the RPC (confirming by polling, see ./confirm). Also the RPC's recent priority fees for the engine.
 *
 * Blockhashes last about 30 s now, so one is fetched right before the wallet prompt and, if it
 * expires before a transaction lands, that transaction is rebuilt and approved again once.
 */
import {
  AddressLookupTableAccount,
  Connection,
  PublicKey,
  TransactionExpiredBlockheightExceededError,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  type SendOptions,
} from "@solana/web3.js";
import {
  closesAfterFailedSales,
  isWalletRejection,
  type Address,
  type Chain,
  type PlannedTransaction,
  type PriorityFees,
  type SendOutcome,
  type Simulation,
} from "@/engine";
import { watchSignatures } from "./confirm";

/** The parts of the wallet adapter's `useWallet()` that signing needs. */
export interface WalletSigner {
  /** Undefined when the wallet can't sign several at once (e.g. some Android wallets over MWA). */
  signAllTransactions?: <T extends VersionedTransaction>(transactions: T[]) => Promise<T[]>;
  sendTransaction: (transaction: VersionedTransaction, connection: Connection, options?: SendOptions) => Promise<string>;
}

/** Stop and rebuild instead of sending when this few blocks of a blockhash's life are left. */
const EXPIRY_MARGIN_BLOCKS = 20;

export function createRpcPriorityFees(connection: Connection): PriorityFees {
  return {
    async getRecentPrioritizationFees(writableAccounts) {
      const fees = await connection.getRecentPrioritizationFees({
        lockedWritableAccounts: writableAccounts.map((address) => new PublicKey(address)),
      });
      return fees.map((fee) => fee.prioritizationFee);
    },
  };
}

export function createRpcChain(connection: Connection, wallet: WalletSigner): Chain {
  return {
    async simulate(owner, transactions) {
      const simulations: Simulation[] = [];
      // One at a time: public RPCs rate-limit bursts.
      for (const tx of transactions) {
        const { value } = await connection.simulateTransaction(compile(owner, tx, PublicKey.default.toBase58()), {
          sigVerify: false,
          replaceRecentBlockhash: true,
          commitment: "confirmed",
        });
        simulations.push({ error: value.err ?? null, unitsConsumed: value.unitsConsumed });
      }
      return simulations;
    },

    async signAndSend(owner, transactions) {
      const outcomes: SendOutcome[] = new Array(transactions.length);
      let pending = transactions.map((_, i) => i);
      /** Closes after a sale are held back when that sale didn't land: they would only fail. */
      const heldBack = (i: number, settledNow: ReadonlyMap<number, SendOutcome>) => {
        const landed = transactions.map((_, j) => (settledNow.get(j) ?? outcomes[j])?.status === "done");
        return closesAfterFailedSales(transactions, landed).includes(i);
      };
      for (let attempt = 0; attempt < 2 && pending.length > 0; attempt++) {
        const lastAttempt = attempt === 1;
        const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
        const compiled = pending.map((i) => compile(owner, transactions[i], blockhash));
        const watcher = watchSignatures(connection, lastValidBlockHeight);
        const confirm = async (signature: string): Promise<SendOutcome> => {
          const { err } = await watcher.confirm(signature);
          return err ? { status: "failed", signature, error: err } : { status: "done", signature };
        };

        let results: PromiseSettledResult<SendOutcome>[];
        if (wallet.signAllTransactions) {
          let signed: VersionedTransaction[];
          try {
            signed = await wallet.signAllTransactions(compiled);
          } catch (error) {
            for (const i of pending) outcomes[i] = { status: "failed", reason: walletReason(error) };
            return outcomes;
          }
          // A slow approval can outlast the blockhash: rebuild now rather than send something that can't land.
          if (!lastAttempt && (await connection.getBlockHeight("confirmed")) > lastValidBlockHeight - EXPIRY_MARGIN_BLOCKS) {
            continue;
          }
          // Send exactly what the wallet returned: it may have added its own checks. Closes of
          // sold accounts go once the sales have landed: until then those accounts aren't empty.
          const send = async (tx: VersionedTransaction) =>
            confirm(await connection.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 3 }));
          results = new Array(signed.length);
          const sentFirst = new Map<number, SendOutcome>();
          const expiredSales = new Map<number, unknown>();
          const sendOrHold = async (k: number): Promise<SendOutcome> => {
            const i = pending[k];
            // A sale whose blockhash expired is sent again on the next attempt: its close goes with it.
            const expired = [...expiredSales].find(([j]) => transactions[j].holdings.some((h) => transactions[i].holdings.includes(h)));
            if (expired) throw expired[1];
            return heldBack(i, sentFirst) ? { status: "not-sent" } : send(signed[k]);
          };
          for (const wave of [false, true]) {
            const ks = signed.flatMap((_, k) => (Boolean(transactions[pending[k]].afterSale) === wave ? [k] : []));
            const settled = await Promise.allSettled(ks.map(sendOrHold));
            settled.forEach((result, j) => {
              results[ks[j]] = result;
              if (result.status === "fulfilled") sentFirst.set(pending[ks[j]], result.value);
              else if (isExpired(result.reason)) expiredSales.set(pending[ks[j]], result.reason);
            });
          }
        } else {
          // The wallet signs and sends each one itself: one prompt per transaction.
          results = [];
          const sentSoFar = new Map<number, SendOutcome>();
          const expiredSales = new Map<number, unknown>();
          for (const [k, tx] of compiled.entries()) {
            const i = pending[k];
            // A sale whose blockhash expired is sent again on the next attempt: its close goes with it.
            const expired = [...expiredSales].find(([j]) => transactions[j].holdings.some((h) => transactions[i].holdings.includes(h)));
            if (expired) {
              results.push({ status: "rejected", reason: expired[1] });
              continue;
            }
            if (heldBack(i, sentSoFar)) {
              results.push({ status: "fulfilled", value: { status: "not-sent" } });
              continue;
            }
            try {
              const outcome = await confirm(await wallet.sendTransaction(tx, connection, { skipPreflight: true }));
              sentSoFar.set(i, outcome);
              results.push({ status: "fulfilled", value: outcome });
            } catch (error) {
              if (isExpired(error)) {
                expiredSales.set(i, error);
                results.push({ status: "rejected", reason: error });
                continue;
              }
              for (const i of pending.slice(k)) outcomes[i] = { status: "failed", reason: walletReason(error) };
              pending = pending.slice(0, k);
              break;
            }
          }
        }

        const expired: number[] = [];
        results.forEach((result, k) => {
          const i = pending[k];
          if (result.status === "fulfilled") outcomes[i] = result.value;
          else if (isExpired(result.reason)) expired.push(i);
          else outcomes[i] = { status: "failed", reason: sendReason(result.reason) };
        });
        pending = expired;
      }
      for (const i of pending) outcomes[i] = { status: "failed", error: "BlockhashNotFound" };
      return outcomes;
    },

    promptsFor(count) {
      return wallet.signAllTransactions ? Math.min(count, 1) : count;
    },

    explorerUrl(signature) {
      return `https://explorer.solana.com/tx/${signature}`;
    },
  };
}

/** A v0 transaction paid and signed by the owner alone, from the engine's instructions and lookup tables. */
export function compile(owner: Address, tx: PlannedTransaction, blockhash: string): VersionedTransaction {
  // Jupiter hands the tables over already resolved, so there is nothing to fetch.
  const lookupTables = Object.entries(tx.addressLookupTables).map(
    ([table, addresses]) =>
      new AddressLookupTableAccount({
        key: new PublicKey(table),
        state: {
          deactivationSlot: 2n ** 64n - 1n,
          lastExtendedSlot: 0,
          lastExtendedSlotStartIndex: 0,
          addresses: addresses.map((address) => new PublicKey(address)),
        },
      }),
  );
  const message = new TransactionMessage({
    payerKey: new PublicKey(owner),
    recentBlockhash: blockhash,
    instructions: tx.instructions.map(
      (ix) =>
        new TransactionInstruction({
          programId: new PublicKey(ix.programId),
          keys: ix.accounts.map((account) => ({ ...account, pubkey: new PublicKey(account.pubkey) })),
          data: Buffer.from(ix.data, "base64"),
        }),
    ),
  }).compileToV0Message(lookupTables);
  return new VersionedTransaction(message);
}

function isExpired(error: unknown): boolean {
  return (
    error instanceof TransactionExpiredBlockheightExceededError ||
    (error instanceof Error && error.name === "TransactionExpiredBlockheightExceededError")
  );
}

function walletReason(error: unknown): string {
  if (isWalletRejection(error)) return "You cancelled in your wallet. Nothing was sent.";
  return "Your wallet couldn't sign this. Nothing was sent.";
}

function sendReason(error: unknown): string {
  console.error(error);
  return "Couldn't reach the network to send this. It may not have gone through; check before trying again.";
}
