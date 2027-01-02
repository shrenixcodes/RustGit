import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Button } from "../components/Button";
import { CopyButton } from "../components/CopyButton";
import { ErrorNotice } from "../components/ErrorNotice";
import { PAGE_SCROLLER } from "../components/scroller";
import type { BranchInk } from "../features/history/lines";
import { RefNames } from "../features/history/RefNames";
import { formatAbsolute, formatRelative, isoTime } from "../features/history/time";
import { useCommitDetails, useCommitFileDiff } from "../services/queries";
import type { CommitDetails, HeadState, LogCommit, RefEntry } from "../services/types";
import { ChangedFiles, type ChangedFile } from "./ChangedFiles";
import { commitItems } from "./commitItems";
import { headlineLength, linesOfText, reflow } from "./message";
import { ReadOnlyDiff } from "./ReadOnlyDiff";
import { splitMessage } from "./useCommitComposer";

/** Somebody who holds an arrow key does not read: only the commit where that ends is read from Git. */
const REST_MS = 120;
/** A description longer than this is shown in part at first. */
const MOST_LINES = 11;

interface CommitPageProps {
  repositoryId: number;
  commit: LogCommit;
  refs: readonly RefEntry[];
  head: HeadState | undefined;
  /** The commit that is checked out. */
  headOid: string | null;
  /** Colour of the commit's line. */
  ink: BranchInk;
  /** Somebody goes from commit to commit with the arrow keys. */
  passing: boolean;
  onGoTo: (oid: string) => void;
  /** Between the message and the files: what is only said of a place on the map. */
  children?: ReactNode;
}

/** A commit: what it did as a headline, who and why beside it, and all of its changes to read. */
export function CommitPage({ repositoryId, commit, refs, head, headOid, ink, passing, onGoTo, children }: CommitPageProps) {
  const details = useCommitDetails(repositoryId, commit.oid, useRested(passing));
  const { summary, description } = details.data === undefined ? { summary: commit.summary, description: "" } : splitMessage(details.data.message);
  const detachedHere: boolean = head?.kind === "detached" && head.oid === commit.oid;
  const files: readonly ChangedFile[] | undefined = details.data?.files;
  const diff = useCallback((file: ChangedFile, height: number) => <Diff repositoryId={repositoryId} oid={commit.oid} file={file} height={height} />, [repositoryId, commit.oid]);

  return (
    <div {...PAGE_SCROLLER} tabIndex={-1} className="rg-scroller h-full">
      <header className="grid gap-x-10 gap-y-3 pt-4 pr-16 pb-5 pl-8 @min-[820px]/page:grid-cols-[minmax(0,1.32fr)_minmax(0,1fr)]">
        <h2 data-selectable data-length={headlineLength(summary)} className="rg-headline min-w-0 break-words">
          {summary === "" ? "(no message)" : summary}
        </h2>
        <div className="min-w-0 pt-1">
          {description !== "" && <Description text={description} />}
          <div className="flex min-h-7 flex-wrap items-center gap-x-4 gap-y-1 text-fg-muted">
            {(refs.length > 0 || detachedHere) && (
              <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                <RefNames refs={refs} head={head} detachedHead={detachedHere} ink={ink} max={12} wraps />
              </span>
            )}
            <span data-selectable title={`${commit.authorName} <${commit.authorEmail}>`}>
              {commit.authorName}
            </span>
            <time dateTime={isoTime(commit.authorTime)} title={formatAbsolute(commit.authorTime)}>
              {formatRelative(commit.authorTime)}
            </time>
            <span className="flex items-center gap-0.5">
              <span data-selectable title={commit.oid} className="font-mono text-[0.9em]">
                {commit.oid.slice(0, 7)}
              </span>
              <CopyButton value={commit.oid} label="Copy the full commit id" />
            </span>
          </div>
          {details.data !== undefined && <Origin details={details.data} onGoTo={onGoTo} />}
          <div className="-ml-2 flex flex-wrap items-center">
            {commitItems(commit, head, headOid).map((item) => (
              <Button key={item.id} variant="text" onClick={item.run}>
                {item.label}
              </Button>
            ))}
          </div>
        </div>
      </header>
      {children}
      {details.isError ? (
        <div className="px-8">
          <ErrorNotice title="Could not read the commit" error={details.error} actions={<Button onClick={() => void details.refetch()}>Try again</Button>} />
        </div>
      ) : files === undefined ? (
        <p className="rg-late px-8 py-2 text-fg-muted">Reading the commit…</p>
      ) : (
        <ChangedFiles files={files} note={commit.parents.length > 1 ? "compared with the first parent" : undefined} diff={diff} />
      )}
    </div>
  );
}

/** False until somebody who passes by has stopped for a moment. */
function useRested(passing: boolean): boolean {
  const [rested, setRested] = useState<boolean>(!passing);
  useEffect(() => {
    if (rested) return;
    const timer: number = window.setTimeout(() => setRested(true), REST_MS);
    return () => window.clearTimeout(timer);
  }, [rested]);
  return rested;
}

function Diff({ repositoryId, oid, file, height }: { repositoryId: number; oid: string; file: ChangedFile; height: number }) {
  return <ReadOnlyDiff diff={useCommitFileDiff(repositoryId, oid, file.path, file.originalPath ?? null)} height={height} />;
}

function Description({ text }: { text: string }) {
  const flowing: string = useMemo(() => reflow(text), [text]);
  const long: boolean = useMemo(() => linesOfText(flowing) > MOST_LINES + 2, [flowing]);
  const [whole, setWhole] = useState<boolean>(false);
  return (
    <div className="mb-1.5">
      <p data-selectable className={`text-lg break-words whitespace-pre-wrap text-fg-secondary ${long && !whole ? "line-clamp-11" : ""}`}>
        {flowing}
      </p>
      {long && (
        <Button variant="text" aria-expanded={whole} onClick={() => setWhole(!whole)} className="-ml-2">
          {whole ? "Show less" : "Show the whole text"}
        </Button>
      )}
    </div>
  );
}

/** Who committed it, if somebody else than the author, and what it is based on. */
function Origin({ details, onGoTo }: { details: CommitDetails; onGoTo: (oid: string) => void }) {
  const { committerName, committerEmail, committerTime, parents } = details;
  const other: boolean = committerName !== details.authorName || committerEmail !== details.authorEmail;
  return (
    <div className="flex min-h-7 flex-wrap items-center gap-x-4 text-fg-muted">
      {other && (
        <span data-selectable title={`${committerName} <${committerEmail}>`}>
          committed by {committerName},{" "}
          <time dateTime={isoTime(committerTime)} title={formatAbsolute(committerTime)}>
            {formatRelative(committerTime)}
          </time>
        </span>
      )}
      {parents.length === 0 ? (
        <span>the first commit</span>
      ) : (
        <span className="flex flex-wrap items-center">
          {parents.length === 1 ? "follows" : "joins"}
          {parents.map((parent, index) => (
            <button
              key={parent}
              type="button"
              aria-label={parent.slice(0, 7)}
              title={parents.length === 1 ? "Open this commit" : index === 0 ? "Open the last commit of the branch it was merged into" : "Open the last commit of the branch that was merged"}
              onClick={() => onGoTo(parent)}
              className="ml-0.5 h-6 rounded-md px-1.5 font-mono text-[0.9em] text-fg-secondary transition-colors hover:bg-fill hover:text-fg"
            >
              {parent.slice(0, 7)}
            </button>
          ))}
        </span>
      )}
    </div>
  );
}
