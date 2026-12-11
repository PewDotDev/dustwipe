import type { Problem } from "@/engine";

/**
 * A plain-language problem with a retry: what happened, what it means for the user's wallet, and
 * a button to try again. `compact` fits under a card.
 */
export function ProblemNotice({
  problem,
  onRetry,
  compact = false,
}: {
  problem: Pick<Problem, "title" | "message"> & { retry?: boolean };
  onRetry?: () => void;
  compact?: boolean;
}) {
  return (
    <div
      role="alert"
      className={`mx-auto flex w-full max-w-md flex-col gap-2 rounded-3xl border border-rose-400/30 bg-rose-400/5 ${compact ? "px-4 py-3" : "px-5 py-5"}`}
    >
      <h2 className={`font-semibold text-rose-200 ${compact ? "text-sm" : "text-lg"}`}>{problem.title}</h2>
      <p className={`text-muted ${compact ? "text-xs" : "text-sm"}`}>{problem.message}</p>
      {onRetry && problem.retry !== false && (
        <button
          type="button"
          onClick={onRetry}
          className="min-h-11 self-start rounded-full border border-sky-400/60 px-4 text-sm font-semibold text-sky-300 hover:bg-sky-400/10"
        >
          Try again
        </button>
      )}
    </div>
  );
}

/** Nothing to swipe: a calm message, not an error. */
export function EmptyNotice({ title, message, children }: { title: string; message: string; children?: React.ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-md flex-col items-center gap-2 rounded-3xl border border-dashed border-white/15 px-5 py-8 text-center">
      <h2 className="font-heading text-xl font-semibold">{title}</h2>
      <p className="text-sm text-muted">{message}</p>
      {children}
    </div>
  );
}
