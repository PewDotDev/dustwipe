/**
 * What went wrong, in plain language: failures from the outside world tagged with where they
 * came from (the Solana network, market data, sale prices, the wallet), and the words the app
 * shows for each, always with a way to try again.
 */

/** Where a failure came from. */
export type ProblemSource = "wallet" | "market-data" | "sale-prices";

/** Thrown by an adapter when the service it calls is rate limiting. */
export class RateLimitedError extends Error {
  constructor(message = "Rate limited") {
    super(message);
    this.name = "RateLimitedError";
  }
}

/**
 * Thrown by an adapter when the service turned the request down (HTTP 401, 403 or another 4xx
 * other than 429): it answered, so "didn't answer" would mislead. Usually a setup problem.
 */
export class RefusedError extends Error {
  constructor(message = "Refused") {
    super(message);
    this.name = "RefusedError";
  }
}

/** A failure from one of the outside services the engine reads, tagged with its source. */
export class SourceError extends Error {
  readonly source: ProblemSource;
  readonly rateLimited: boolean;
  readonly refused: boolean;
  constructor(source: ProblemSource, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "SourceError";
    this.source = source;
    this.rateLimited = isRateLimited(cause);
    this.refused = cause instanceof RefusedError;
  }
}

/** Runs one read against a source, tagging anything it throws with that source. */
export async function fromSource<T>(source: ProblemSource, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    throw error instanceof SourceError ? error : new SourceError(source, error);
  }
}

/** The same adapter, with every failure tagged with `source`. */
export function taggedWith<T extends object>(source: ProblemSource, adapter: T): T {
  return Object.fromEntries(
    Object.entries(adapter).map(([name, value]) => [
      name,
      typeof value === "function" ? (...args: unknown[]) => fromSource(source, () => value.apply(adapter, args)) : value,
    ]),
  ) as T;
}

function isRateLimited(error: unknown): boolean {
  if (error instanceof RateLimitedError) return true;
  const message = error instanceof Error ? error.message : String(error);
  return /\b429\b|too many requests|rate.?limit/i.test(message);
}

export interface Problem {
  /** A short heading. */
  title: string;
  /** One or two plain-language sentences: what happened and what to do. */
  message: string;
  /** Whether trying again can help. */
  retry: boolean;
}

/** EIP-1193's "user rejected the request", which Solana wallets reuse. */
const USER_REJECTED = 4001;

/**
 * Whether the user said no in their wallet. Wallet adapters wrap the wallet's own error
 * (`error.error` or `error.cause`), so those are checked too.
 */
export function isWalletRejection(error: unknown, depth = 0): boolean {
  if (!error || typeof error !== "object" || depth > 3) return false;
  const { code, message, error: inner, cause } = error as { code?: unknown; message?: unknown; error?: unknown; cause?: unknown };
  if (code === USER_REJECTED) return true;
  if (typeof message === "string" && /reject|cancel|declin|denied/i.test(message)) return true;
  return isWalletRejection(inner, depth + 1) || isWalletRejection(cause, depth + 1);
}

export function describeProblem(error: unknown): Problem {
  if (isWalletRejection(error)) {
    return {
      title: "You cancelled in your wallet",
      message: "Nothing was sent and nothing in your wallet changed. Approve again when you're ready.",
      retry: true,
    };
  }
  if (error instanceof SourceError && error.source === "wallet") {
    return {
      title: "Couldn't read your wallet",
      message: error.rateLimited
        ? "The Solana network is busy right now. Nothing in your wallet changed. Wait a few seconds and try again."
        : error.refused
          ? "The Solana network turned Dustwipe's request down. Nothing in your wallet changed. Try again later; if it keeps happening, Dustwipe's connection to Solana needs fixing."
          : "The Solana network didn't answer. Nothing in your wallet changed. Try again in a moment.",
      retry: true,
    };
  }
  if (error instanceof SourceError && error.source === "market-data") {
    return {
      title: "Couldn't load token prices",
      message: error.rateLimited
        ? "Coingecko, where Dustwipe gets token prices, is busy. Nothing in your wallet changed. Wait a minute and try again."
        : "Coingecko didn't answer, so Dustwipe can't check your tokens yet. Nothing in your wallet changed. Try again in a moment.",
      retry: true,
    };
  }
  if (error instanceof SourceError && error.source === "sale-prices") {
    return {
      title: "Couldn't check the sale price",
      message: `${error.rateLimited ? "Jupiter is busy" : "Jupiter didn't answer"}, so Dustwipe can't tell yet what this would sell for. You can still swipe it: selling or burning is settled at review.`,
      retry: true,
    };
  }
  return { title: "Something went wrong", message: "Nothing in your wallet changed. Try again in a moment.", retry: true };
}
