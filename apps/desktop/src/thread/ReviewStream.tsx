import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Search, X } from "lucide-react";
import { IconButton } from "../components/Button";
import { Input } from "../components/Input";
import { matchesFilter } from "../features/changes/changeLabels";
import { useStaging, useTotals, type StagingRequest } from "../services/queries";
import type { ChangeTotals, FileStatus, StatusSnapshot } from "../services/types";
import { usePreferences } from "../stores/preferences";
import { useUi } from "../stores/ui";
import { ChangesIndex } from "./ChangesIndex";
import { CommitForm, type MessageFields } from "./CommitForm";
import { ConflictResolver } from "./ConflictResolver";
import { ReviewList, type Jump } from "./ReviewList";
import { ReviewProblems } from "./ReviewProblems";
import { countsByPath, inOrder, stageFile as buildStageRequest } from "./reviewRows";
import { ReviewToolbar } from "./ReviewToolbar";
import { useAutoOpenFiles } from "./useAutoOpenFiles";
import type { CommitComposer } from "./useCommitComposer";

/** A list this short can be read at a glance. */
const FILTER_FROM = 6;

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

  const staged: ChangeTotals | undefined = composer.totals.data;
  const unstagedTotals = useTotals(repositoryId, "unstaged");
  const unstaged: ChangeTotals | undefined = unstagedTotals.data;
  const totals = useMemo(() => [staged, unstaged], [staged, unstaged]);
  const counted: boolean = !composer.totals.isPending && !unstagedTotals.isPending;
  const { open, change, toggle } = useAutoOpenFiles({ files, totals, counted, personality, frame });

  const readable: number = files.filter((file) => !file.conflicted).length;
  const allOpen: boolean = files.every((file) => open.has(file.path) || file.conflicted);

  /** The file whose conflicts are being resolved, in place of the list. */
  const [resolving, setResolving] = useState<string | null>(null);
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
      const request: StagingRequest | null = buildStageRequest(file);
      if (request === null) return;
      latest.current.staging.mutate(request);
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
  const dismissStale = useCallback((): void => {
    setOutdated(false);
    if (staging.error?.kind === "stale_diff") staging.reset();
  }, [staging]);

  const toggleAll = useCallback((): void => {
    // Only affect currently visible files so hidden/filtered-out files keep their open state.
    change((current) => {
      const next: Set<string> = new Set(current);
      if (allOpen) {
        for (const file of files) next.delete(file.path);
      } else {
        for (const file of files) if (!file.conflicted) next.add(file.path);
      }
      return next;
    });
  }, [allOpen, change, files]);

  if (resolving !== null) {
    return <ConflictResolver key={resolving} repositoryId={repositoryId} path={resolving} status={status} onBack={() => setResolving(null)} />;
  }

  const total: number = status.files.length;
  const toStage: number = status.files.filter((file) => !file.conflicted && file.unstaged !== null).length;
  const filtering: boolean = total >= FILTER_FROM || filter !== "";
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
              <ReviewToolbar
                visibleCount={files.length}
                readableCount={readable}
                toStage={toStage}
                stagedFiles={composer.stagedFiles}
                allOpen={allOpen}
                ignoreWhitespace={ignoreWhitespace}
                onStageAll={() => {
                  staging.mutate({ kind: "stage_all" });
                  focusList();
                }}
                onUnstageAll={() => {
                  staging.mutate({ kind: "unstage_all" });
                  focusList();
                }}
                onToggleAll={toggleAll}
                onIgnoreWhitespaceChange={setIgnoreWhitespace}
              />
            )}
            <ReviewProblems stale={stale} error={staging.error} truncated={status.truncated === true} onDismissStale={dismissStale} onResetError={() => staging.reset()} />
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
