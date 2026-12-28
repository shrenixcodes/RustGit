import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Search, X } from "lucide-react";
import { Button, IconButton } from "../components/Button";
import { Checkbox } from "../components/Checkbox";
import { ErrorNotice } from "../components/ErrorNotice";
import { Input } from "../components/Input";
import { matchesFilter } from "../features/changes/changeLabels";
import { useStaging, useTotals } from "../services/queries";
import type { ChangeTotals, FileStatus, StatusSnapshot } from "../services/types";
import { lineHeightFor, usePreferences } from "../stores/preferences";
import { useUi } from "../stores/ui";
import { ChangesIndex } from "./ChangesIndex";
import { CommitForm, type MessageFields } from "./CommitForm";
import { ConflictResolver } from "./ConflictResolver";
import { DiffLayoutChoice } from "./DiffLayoutChoice";
import { ReviewList, type Jump } from "./ReviewList";
import { filesThatFit } from "./diffParts";
import { countsByPath, inOrder, isNewFolder, stagedPaths } from "./reviewRows";
import type { CommitComposer } from "./useCommitComposer";

export type { MessageFields } from "./CommitForm";

/** A list this short can be read at a glance. */
const FILTER_FROM = 6;
/** Opening all files at once is offered up to this many: every one of them is a diff to read. */
const OPEN_ALL_LIMIT = 100;
/** Lines of a new file, as long as nobody has counted them. */
const NEW_FILE_LINES = 12;

interface ReviewStreamProps {
  repositoryId: number;
  status: StatusSnapshot;
  composer: CommitComposer;
  fields: RefObject<MessageFields>;
  /** Opened with the keyboard: the list takes it over. */
  focusOnOpen: boolean;
  onGoTo: (oid: string) => void;
}

/** The uncommitted changes: the message of the next commit, then every changed file. */
export function ReviewStream({ repositoryId, status, composer, fields, focusOnOpen, onGoTo }: ReviewStreamProps) {
  const personality = usePreferences((state) => state.personality);
  const layout = useUi((state) => state.reviewLayout);
  const ignoreWhitespace: boolean = useUi((state) => state.reviewIgnoreWhitespace);
  const setIgnoreWhitespace = useUi((state) => state.setReviewIgnoreWhitespace);
  const staging = useStaging(repositoryId);
  const frame = useRef<HTMLDivElement>(null);
  const focusList = useCallback((): void => frame.current?.querySelector<HTMLElement>('[role="tree"]')?.focus({ preventScroll: true }), []);

  const [filter, setFilter] = useState<string>("");
  const files: FileStatus[] = useMemo(() => inOrder(status.files.filter((file) => matchesFilter(file, filter))), [status.files, filter]);

  // The first file is open from the start, and as many of the next ones as the screen has room for.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(worthReading(files).slice(0, 1).map((file) => file.path)));
  const staged: ChangeTotals | undefined = composer.totals.data;
  const unstagedTotals = useTotals(repositoryId, "unstaged");
  const unstaged: ChangeTotals | undefined = unstagedTotals.data;
  const totals = useMemo(() => [staged, unstaged], [staged, unstaged]);
  const counted: boolean = !composer.totals.isPending && !unstagedTotals.isPending;
  const chosen = useRef<boolean>(false);
  useEffect(() => {
    if (!counted || chosen.current) return;
    chosen.current = true;
    const lines: Map<string, number> = new Map();
    for (const file of totals.flatMap((side) => side?.files ?? [])) lines.set(file.path, (lines.get(file.path) ?? 0) + (file.added ?? 0) + (file.deleted ?? 0));
    const room: number = (frame.current?.clientHeight || 600) / lineHeightFor(personality) - files.length * 1.5;
    const fitting: ReadonlySet<string> = filesThatFit(
      worthReading(files).map((file) => ({ path: file.path, lines: file.unstaged === "untracked" ? NEW_FILE_LINES : (lines.get(file.path) ?? 0) })),
      room,
    );
    setOpen((current) => new Set([...current, ...fitting]));
  }, [counted, totals, files, personality]);
  const change = useCallback((update: (current: ReadonlySet<string>) => ReadonlySet<string>): void => {
    chosen.current = true;
    setOpen(update);
  }, []);
  const readable: number = files.filter((file) => !file.conflicted).length;
  const allOpen: boolean = files.every((file) => open.has(file.path) || file.conflicted);

  /** The file whose conflicts are being resolved, in place of the list. */
  const [resolving, setResolving] = useState<string | null>(null);

  const toggle = useCallback(
    (path: string): void =>
      change((current) => {
        const next: Set<string> = new Set(current);
        if (!next.delete(path)) next.add(path);
        return next;
      }),
    [change],
  );
  const counts = useMemo(() => countsByPath(totals), [totals]);

  /** The file at the top of the list, or the one that has the keyboard. */
  const [reading, setReading] = useState<string | null>(null);
  const [jump, setJump] = useState<Jump | null>(null);
  const latest = useRef({ files, staging });
  latest.current = { files, staging };
  const goToFile = useCallback(
    (path: string): void => {
      const file: FileStatus | undefined = latest.current.files.find((candidate) => candidate.path === path);
      if (file?.conflicted === true) setResolving(path);
      else change((current) => (current.has(path) ? current : new Set([...current, path])));
      setReading(path);
      setJump((last) => ({ path, at: (last?.at ?? 0) + 1 }));
    },
    [change],
  );
  const stageFile = useCallback(
    (file: FileStatus): void => {
      if (latest.current.staging.isPending) return;
      latest.current.staging.mutate(file.unstaged !== null ? { kind: "stage", paths: [file.path] } : { kind: "unstage", paths: stagedPaths(file) });
      focusList();
    },
    [focusList],
  );

  // Git no longer reports the conflict: it was resolved here or elsewhere.
  useEffect(() => {
    if (resolving !== null && !status.files.some((file) => file.path === resolving && file.conflicted)) setResolving(null);
  }, [resolving, status.files]);
  // The resolver takes the keyboard along; coming back, it belongs to the list again.
  const wasResolving = useRef<boolean>(false);
  useEffect(() => {
    if (wasResolving.current && resolving === null) focusList();
    wasResolving.current = resolving !== null;
  }, [resolving, focusList]);

  /** The file changed while a question about one of its hunks was open. */
  const [outdated, setOutdated] = useState<boolean>(false);
  const onOutdated = useCallback((): void => setOutdated(true), []);
  useEffect(() => {
    if (staging.isPending) setOutdated(false);
  }, [staging.isPending]);
  const stale: boolean = outdated || staging.error?.kind === "stale_diff";

  if (resolving !== null) {
    return <ConflictResolver repositoryId={repositoryId} path={resolving} status={status} onBack={() => setResolving(null)} />;
  }

  const total: number = status.files.length;
  const toStage: number = status.files.filter((file) => !file.conflicted && file.unstaged !== null).length;
  const filtering: boolean = total >= FILTER_FROM || filter !== "";
  const problems = (
    <>
      {stale ? (
        <p role="alert" className="shrink-0 pr-5 pb-2 text-warning">
          The file changed since this diff was read, so nothing was done. This is how it looks now.
        </p>
      ) : (
        staging.error !== null && (
          <div className="shrink-0 pr-5 pb-2">
            <ErrorNotice title="Nothing was changed" error={staging.error} actions={<Button onClick={() => staging.reset()}>Close</Button>} />
          </div>
        )
      )}
      {status.truncated === true && (
        <p role="status" className="shrink-0 pr-5 pb-2 text-warning">
          There are more changes than RustGit reads at once, so files are missing from this list.
        </p>
      )}
    </>
  );
  return (
    // The list of the diffs has the scroll bar here. All the rest stands where it does on the page of a commit.
    <div className="rg-scroller h-full [scrollbar-gutter:auto]">
      <div
        className="flex h-full flex-col pr-3"
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
          event.preventDefault();
          event.stopPropagation();
          composer.submit();
        }}
      >
        <CommitForm repositoryId={repositoryId} composer={composer} changedFiles={total} fields={fields} onLeave={focusList} onGoTo={onGoTo} />
        {/* A window can be too low for the message, the bar and some lines of code: then all of it scrolls. */}
        <div className="flex min-h-[calc(72px+min(70cqh,204px))] flex-1 flex-col gap-x-6.5 @min-[700px]/page:grid @min-[700px]/page:min-h-[calc(36px+min(70cqh,204px))] @min-[700px]/page:grid-cols-(--rg-index) @min-[700px]/page:grid-rows-[minmax(0,1fr)]">
          {total > 0 && (
            <div className="flex min-h-0 min-w-0 flex-col pl-8 @max-[700px]/page:pr-16">
              {filtering && (
                <Input
                  type="search"
                  aria-label="Filter changed files"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape" && event.key !== "ArrowDown") return;
                    event.preventDefault();
                    event.stopPropagation();
                    if (event.key === "Escape" && filter !== "") setFilter("");
                    else focusList();
                  }}
                  placeholder="Filter files"
                  icon={<Search aria-hidden className="size-4" />}
                  action={
                    filter === "" ? undefined : (
                      <IconButton label="Clear filter" onClick={() => setFilter("")} className="-mr-1.5">
                        <X aria-hidden className="size-4" />
                      </IconButton>
                    )
                  }
                  className="mb-1 shrink-0"
                />
              )}
              <div className="-mx-3 flex min-h-0 flex-1 flex-col @max-[700px]/page:hidden">
                <ChangesIndex files={files} counts={counts} current={reading ?? files[0]?.path ?? null} onChoose={goToFile} onStage={stageFile} />
              </div>
            </div>
          )}
          <div className={`flex min-h-0 min-w-0 flex-1 flex-col ${total === 0 ? "col-span-full pl-8" : "@max-[700px]/page:pl-8"}`}>
            {total > 0 && (
              // As high as the field beside it.
              <div className="-ml-2 flex min-h-9 shrink-0 flex-wrap items-center gap-x-1 gap-y-1 pr-16 pb-1 @max-[860px]/page:pr-4">
                <Button
                  variant="text"
                  disabled={toStage === 0}
                  title="Stage every changed file"
                  onClick={() => {
                    staging.mutate({ kind: "stage_all" });
                    focusList();
                  }}
                >
                  Stage all
                </Button>
                {composer.stagedFiles > 0 && (
                  <Button
                    variant="text"
                    title="Take everything out of the next commit; the files stay as they are"
                    onClick={() => {
                      staging.mutate({ kind: "unstage_all" });
                      focusList();
                    }}
                  >
                    Unstage all
                  </Button>
                )}
                <span className="ml-auto flex items-center gap-1">
                  {(allOpen || files.length <= OPEN_ALL_LIMIT) && readable > 1 && (
                    <Button variant="text" onClick={() => change(() => (allOpen ? new Set() : new Set(files.map((file) => file.path))))} className="@max-[860px]/page:hidden">
                      {allOpen ? "Close all" : "Open all"}
                    </Button>
                  )}
                  <Checkbox checked={ignoreWhitespace} onChange={setIgnoreWhitespace} title="Only for reading: parts of a file cannot be staged meanwhile" className="mr-3 ml-1 text-fg-secondary">
                    Ignore whitespace
                  </Checkbox>
                  <DiffLayoutChoice />
                </span>
              </div>
            )}
            {problems}
            <div ref={frame} className="-mr-3 min-h-0 flex-1">
              <ReviewList
                repositoryId={repositoryId}
                files={files}
                open={open}
                layout={layout}
                ignoreWhitespace={ignoreWhitespace}
                counts={counts}
                staging={staging}
                empty={total === 0 ? "No changes. Everything is committed." : `No changed files match “${filter}”.`}
                focusOnOpen={focusOnOpen}
                jump={jump}
                onReading={setReading}
                onToggle={toggle}
                onResolve={setResolving}
                onOutdated={onOutdated}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Files whose diff can be shown right away and says more than their name. Of a deleted file the name says it all, unless there is nothing else. */
function worthReading(files: readonly FileStatus[]): FileStatus[] {
  const readable: FileStatus[] = files.filter((file) => !file.conflicted && !isNewFolder(file));
  const others: FileStatus[] = readable.filter((file) => file.staged !== "deleted" && file.unstaged !== "deleted");
  return others.length > 0 ? others : readable;
}
