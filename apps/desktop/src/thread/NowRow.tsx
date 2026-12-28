import type { RefObject } from "react";
import { Button } from "../components/Button";
import { countChanges, type StatusCounts } from "../features/changes/changeLabels";
import { NextCommit } from "../features/history/GraphCell";
import type { StatusSnapshot } from "../services/types";
import { LOOSE_END } from "../stores/workspace";
import { rowTone } from "./CommitRow";
import { focusThread } from "./focusThread";
import { SUMMARY_GUIDE, type CommitComposer } from "./useCommitComposer";

interface NowRowProps {
  /** DOM id, for aria-activedescendant. */
  id: string;
  /** Rows of the history, for screen readers. */
  count: number;
  height: number;
  laneWidth: number;
  contentLeft: number;
  /** It follows the commit that is checked out, somewhere below. */
  linked: boolean;
  focused: boolean;
  unfolded: boolean;
  /** A page is open, and everything but the ring is under it. */
  covered: boolean;
  status: StatusSnapshot;
  composer: CommitComposer;
  summaryInput: RefObject<HTMLInputElement | null>;
  onToggle: () => void;
  onFocusRow: () => void;
  /** Enter in the summary: on to the description. */
  onNext: () => void;
  onGoTo: (oid: string) => void;
}

const files = (count: number): string => (count === 1 ? "1 file" : `${count.toLocaleString("en")} files`);

/** "3 of 11 files staged" */
export function describeStaged(staged: number, total: number): string {
  if (staged === 0) return total === 1 ? "1 changed file" : `${total.toLocaleString("en")} changed files`;
  return staged === total ? `${files(total)} staged` : `${staged.toLocaleString("en")} of ${files(total)} staged`;
}

/** What to write in the summary of the next commit. */
export function summaryHint({ merging, amending }: Pick<CommitComposer, "merging" | "amending">, dirty: boolean): string {
  return merging ? "Your own message for the merge" : dirty || amending ? "What did you change?" : "Nothing to commit. Change a file to start.";
}

/** The next commit: what it will be called, how much of it is ready, and the way to see it. */
export function NowRow({ id, count, height, laneWidth, contentLeft, linked, focused, unfolded, covered, status, composer, summaryInput, onToggle, onFocusRow, onNext, onGoTo }: NowRowProps) {
  const counts: StatusCounts = countChanges(status.files);
  const total: number = status.files.length;
  const dirty: boolean = total > 0;
  const { draft, stagedFiles, refused, reason, done, mutation } = composer;
  const spoken: string = dirty
    ? [counts.conflicted > 0 ? `${counts.conflicted} conflicted` : "", `${counts.staged} staged`, `${counts.unstaged} unstaged`, `${counts.untracked} untracked`].filter((part) => part !== "").join(", ")
    : "nothing changed";
  const length: number = draft.summary.trim().length;

  return (
    <div
      id={id}
      data-row={LOOSE_END}
      role="treeitem"
      aria-level={1}
      aria-setsize={count}
      aria-posinset={1}
      aria-expanded={unfolded}
      aria-selected={focused}
      aria-label={`Uncommitted changes: ${spoken}`}
      title={covered ? "Uncommitted changes" : undefined}
      style={{ top: 0, height, contain: "layout style" }}
      onClick={(event) => {
        if ((event.target as Element).closest("input, button") === null) onToggle();
      }}
      className="group/row absolute right-0 left-0 cursor-default"
    >
      <NextCommit width={contentLeft} height={height} laneWidth={laneWidth} linked={linked} open={unfolded} />
      <div inert={covered} className={`absolute inset-y-1.5 right-2 flex items-center gap-4 rounded-lg px-3 ${rowTone(focused, covered)}`} style={{ left: contentLeft - 12 }}>
        <label className="min-w-0 flex-1">
          <span className="sr-only">Summary of the next commit</span>
          <input
            ref={summaryInput}
            value={draft.summary}
            onFocus={onFocusRow}
            onChange={(event) => composer.update({ summary: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                if (event.ctrlKey || event.metaKey) composer.submit();
                else if (!event.nativeEvent.isComposing) onNext();
              } else if (event.key === "Escape") {
                event.preventDefault();
                focusThread();
              }
            }}
            placeholder={summaryHint(composer, dirty)}
            className="rg-next-title h-9 w-full bg-transparent text-ellipsis text-fg outline-none"
          />
        </label>
        {length > SUMMARY_GUIDE && (
          <span title={`Lists cut summaries off after about ${SUMMARY_GUIDE} characters`} className="rg-figures shrink-0 text-warning">
            {length}
          </span>
        )}
        {refused && (
          <span role="alert" className="shrink-0 text-danger">
            {reason}
          </span>
        )}
        {mutation.isPending && <span className="rg-late shrink-0 text-fg-muted">Committing…</span>}
        {done !== null && (
          <Button variant="text" title="Show this commit" onClick={() => onGoTo(done.oid)} className="rg-notice-anim -mx-2 text-success">
            committed {done.oid.slice(0, 7)}
          </Button>
        )}
        <span role="status" className="sr-only">
          {done === null ? "" : `Committed ${done.summary}`}
        </span>
        {dirty && (
          <>
            {counts.conflicted === 0 && <span className="rg-figures shrink-0 text-fg-muted max-[820px]:hidden">{describeStaged(stagedFiles, total)}</span>}
            <Button variant={counts.conflicted > 0 ? "danger-text" : "text"} aria-label={counts.conflicted > 0 ? undefined : "Review uncommitted changes"} onClick={onToggle} className="-mr-2 -ml-1">
              {counts.conflicted > 0 ? `Resolve ${counts.conflicted === 1 ? "1 conflict" : `${counts.conflicted} conflicts`}` : "Review"}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
