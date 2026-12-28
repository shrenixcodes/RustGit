import { useCallback, useState } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { ArrowLeftRight } from "lucide-react";
import { IconButton } from "../../components/Button";
import { ErrorNotice } from "../../components/ErrorNotice";
import { Input } from "../../components/Input";
import { Field, Page, Section } from "../../components/Page";
import { SegmentedControl, type SegmentOption } from "../../components/SegmentedControl";
import { ipc, type IpcError } from "../../services/ipc";
import { queryKeys, useRefs, useRepositoryStatus } from "../../services/queries";
import type { BranchStatus, Comparison, FileDiff, LogCommit, LogPage, RefEntry } from "../../services/types";
import { useUi } from "../../stores/ui";
import { useWorkspace } from "../../stores/workspace";
import { ChangedFiles, type ChangedFile } from "../../thread/ChangedFiles";
import { ReadOnlyDiff } from "../../thread/ReadOnlyDiff";
import { formatAbsolute, formatRelative, isoTime } from "../history/time";

type Mode = "three" | "two";

const MODES: readonly SegmentOption<Mode>[] = [
  { value: "three", label: "Since they split" },
  { value: "two", label: "As they are now" },
];

/** What the branch that others start from is usually called. */
const MAIN_NAMES: readonly string[] = ["main", "master", "develop", "trunk"];
/** Commits listed per side; the counts stay exact when there are more. */
const COMMIT_LIST_LIMIT = 100;

/** Two branches, tags or commits: what each has that the other does not, and the files that differ (R-16). */
export function CompareView() {
  const repositoryId: number | null = useWorkspace((state) => state.activeRepositoryId);
  if (repositoryId === null) return <Page title="Compare" note="Open a repository to compare its branches." />;
  return (
    <Page title="Compare" note="Shows what two branches, tags or commits do not have in common.">
      <Compare repositoryId={repositoryId} />
    </Page>
  );
}

export function compareSummary(comparison: Comparison, base: string, head: string): string {
  if (comparison.ahead === 0 && comparison.behind === 0) return `${head} and ${base} point at the same history.`;
  const parts: string[] = [];
  if (comparison.ahead > 0) parts.push(`${comparison.ahead} commit${comparison.ahead === 1 ? "" : "s"} in ${head} not in ${base}`);
  if (comparison.behind > 0) parts.push(`${comparison.behind} commit${comparison.behind === 1 ? "" : "s"} in ${base} not in ${head}`);
  return `${parts.join("; ")}.`;
}

/** Before anybody has chosen: the branch that is checked out, beside the main one or the one it follows. */
export function suggestComparison(branch: BranchStatus | undefined, refs: readonly RefEntry[]): { base: string; head: string } {
  const head: string = branch?.head ?? "";
  const main: string | undefined = MAIN_NAMES.find((name) => name !== head && refs.some((entry) => entry.kind === "local" && entry.shortName === name));
  return { base: main ?? branch?.upstream ?? "", head };
}

function Compare({ repositoryId }: { repositoryId: number }) {
  const request = useUi((state) => state.compare);
  const setCompare = useUi((state) => state.setCompare);
  const refs = useRefs(repositoryId);
  const status = useRepositoryStatus(repositoryId);
  const [mode, setMode] = useState<Mode>("three");
  const known: readonly RefEntry[] = (refs.data?.refs ?? []).filter((entry) => !entry.shortName.endsWith("/HEAD"));
  const names: string[] = known.map((entry) => entry.shortName);
  const { base, head } = request ?? suggestComparison(status.data?.branch, known);
  const mergeBase: boolean = mode === "three";
  const comparison: UseQueryResult<Comparison, IpcError> = useQuery({
    queryKey: [...queryKeys.refs(repositoryId), "compare", base, head, mergeBase],
    queryFn: () => ipc.compareRevisions(repositoryId, base, head, mergeBase),
    enabled: base !== "" && head !== "",
  });
  const { data } = comparison;

  return (
    <>
      <div>
        <div className="flex items-end gap-2">
          <RevisionField label="Base" value={base} names={names} onChange={(value) => setCompare({ base: value, head })} />
          <IconButton label="Swap base and head" onClick={() => setCompare({ base: head, head: base })} className="mb-0.5">
            <ArrowLeftRight aria-hidden className="size-4" />
          </IconButton>
          <RevisionField label="Head" value={head} names={names} onChange={(value) => setCompare({ base, head: value })} />
        </div>
        <datalist id="compare-revisions">
          {names.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
        <div className="mt-4 flex min-h-7 flex-wrap items-center gap-x-4 gap-y-2">
          <SegmentedControl label="Compare files" options={MODES} value={mode} onChange={setMode} />
          <p role="status" className="min-w-0 text-fg-secondary">
            {base === "" || head === "" ? (
              "Fill in both sides to compare them."
            ) : data !== undefined ? (
              <>
                {compareSummary(data, base, head)}
                {mergeBase && data.mergeBase === null && " They have no commit in common, so every file counts as new."}
              </>
            ) : comparison.isPending ? (
              <span className="rg-late">
                Comparing {base} and {head}…
              </span>
            ) : null}
          </p>
        </div>
      </div>

      {comparison.isError && <ErrorNotice title="Could not compare" error={comparison.error} />}

      {data !== undefined && (
        <>
          {data.ahead > 0 && <CommitList repositoryId={repositoryId} range={`${data.base}..${data.head}`} count={data.ahead} title={`In ${head}, not in ${base}`} />}
          {data.behind > 0 && <CommitList repositoryId={repositoryId} range={`${data.head}..${data.base}`} count={data.behind} title={`In ${base}, not in ${head}`} />}
          <CompareFiles key={`${data.base} ${data.head} ${mergeBase}`} repositoryId={repositoryId} comparison={data} mergeBase={mergeBase} />
        </>
      )}
    </>
  );
}

function RevisionField({ label, value, names, onChange }: { label: string; value: string; names: string[]; onChange: (value: string) => void }) {
  const [text, setText] = useState<string>(value);
  const [seen, setSeen] = useState<string>(value);
  if (seen !== value) {
    setSeen(value);
    setText(value);
  }
  const commit = (): void => {
    const next: string = text.trim();
    if (next !== value) onChange(next);
  };
  return (
    <Field label={label} className="min-w-0 flex-1">
      <Input
        list="compare-revisions"
        value={text}
        placeholder="branch, tag or commit"
        spellCheck={false}
        onChange={(event) => {
          setText(event.target.value);
          if (names.includes(event.target.value)) onChange(event.target.value);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
        }}
      />
    </Field>
  );
}

function CompareFiles({ repositoryId, comparison, mergeBase }: { repositoryId: number; comparison: Comparison; mergeBase: boolean }) {
  const { base, head, files } = comparison;
  const diff = useCallback(
    (file: ChangedFile, height: number) => <CompareDiff repositoryId={repositoryId} base={base} head={head} mergeBase={mergeBase} file={file} height={height} />,
    [repositoryId, base, head, mergeBase],
  );
  return (
    // Code goes up to the edge.
    <div className="-mr-16 -ml-8">
      <ChangedFiles files={files} diff={diff} />
    </div>
  );
}

interface CompareDiffProps {
  repositoryId: number;
  base: string;
  head: string;
  mergeBase: boolean;
  file: ChangedFile;
  height: number;
}

function CompareDiff({ repositoryId, base, head, mergeBase, file, height }: CompareDiffProps) {
  const diff: UseQueryResult<FileDiff, IpcError> = useQuery({
    // Resolved object ids: the diff never changes.
    queryKey: ["compare-diff", repositoryId, base, head, mergeBase, file.path],
    queryFn: () => ipc.compareFileDiff({ id: repositoryId, base, head, mergeBase, path: file.path, originalPath: file.originalPath ?? null }),
    staleTime: Infinity,
    gcTime: 60_000,
  });
  return <ReadOnlyDiff diff={diff} height={height} />;
}

/** The commits in `range` (`a..b`, resolved object ids), newest first. A click opens one in the history. */
function CommitList({ repositoryId, range, count, title }: { repositoryId: number; range: string; count: number; title: string }) {
  const reveal = useUi((state) => state.revealCommit);
  const commits = useQuery<LogPage, IpcError>({
    queryKey: [...queryKeys.refs(repositoryId), "compare-commits", range],
    queryFn: () => ipc.logPage({ id: repositoryId, revisions: [range], skip: 0, limit: COMMIT_LIST_LIMIT, search: null, since: null, until: null }),
    staleTime: 10_000,
  });
  const hidden: number = count - (commits.data?.commits.length ?? 0);
  return (
    <Section title={title}>
      {commits.isPending && <p className="rg-late text-fg-muted">Reading the commits…</p>}
      {commits.isError && <ErrorNotice title="Could not list the commits" error={commits.error} />}
      {commits.data !== undefined && (
        <ul className="mt-1">
          {commits.data.commits.map((commit: LogCommit) => (
            <li key={commit.oid}>
              <button
                type="button"
                title={`Open ${commit.oid.slice(0, 7)} in the history`}
                onClick={() => reveal(commit.oid)}
                className="-mx-3 flex h-8 w-[calc(100%+24px)] items-center gap-4 rounded-lg px-3 text-left transition-colors hover:bg-hover"
              >
                <span className="rg-row-title min-w-0 flex-1 truncate">{commit.summary === "" ? "(no message)" : commit.summary}</span>
                <span className="max-w-40 shrink-0 truncate text-fg-muted">{commit.authorName}</span>
                <time dateTime={isoTime(commit.authorTime)} title={formatAbsolute(commit.authorTime)} className="rg-figures w-28 shrink-0 truncate text-right text-fg-muted">
                  {formatRelative(commit.authorTime)}
                </time>
              </button>
            </li>
          ))}
          {hidden > 0 && <li className="py-1.5 text-fg-muted">and {hidden.toLocaleString("en")} more not listed here</li>}
        </ul>
      )}
    </Section>
  );
}
