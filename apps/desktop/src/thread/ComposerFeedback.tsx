import { Button } from "../components/Button";
import type { CommitResult } from "../services/types";
import { SUMMARY_GUIDE } from "./useCommitComposer";

/** Git commit summaries are single-line; normalize pasted or typed line breaks consistently. */
export function normalizeSummary(value: string): string {
  return value.replace(/\s*\r?\n\s*/g, " ");
}

interface ComposerFeedbackProps {
  length: number;
  refused: boolean;
  reason: string | null;
  pending: boolean;
  done: CommitResult | null;
  onGoTo: (oid: string) => void;
  /** Inline single-row layout for `NowRow`; multiline below the headline for `CommitForm`. */
  compact?: boolean;
}

/** Shared status, validation, and completion feedback for the commit summary composers. */
export function ComposerFeedback({ length, refused, reason, pending, done, onGoTo, compact = false }: ComposerFeedbackProps) {
  const showWarning: boolean = length > SUMMARY_GUIDE;
  if (!compact && !refused && !showWarning && done === null && !pending) return null;
  const content = (
    <>
      {compact && showWarning && (
        <span title={`Lists cut summaries off after about ${SUMMARY_GUIDE} characters`} className="rg-figures shrink-0 text-warning">
          {length}
        </span>
      )}
      {refused && (
        <span role="alert" className={`${compact ? "shrink-0 " : ""}text-danger`}>
          {reason}
        </span>
      )}
      {!compact && showWarning && (
        <span title={`Lists cut summaries off after about ${SUMMARY_GUIDE} characters`} className="rg-figures text-warning">
          {length} characters
        </span>
      )}
      {pending && <span className={`rg-late ${compact ? "shrink-0 " : ""}text-fg-muted`}>Committing…</span>}
      {done !== null && (
        <Button variant="text" title="Show this commit" onClick={() => onGoTo(done.oid)} className={`rg-notice-anim ${compact ? "-mx-2" : "-ml-2"} text-success`}>
          committed {done.oid.slice(0, 7)}
        </Button>
      )}
    </>
  );
  if (compact) return content;
  return <p className="flex min-h-7 flex-wrap items-center gap-x-4">{content}</p>;
}
