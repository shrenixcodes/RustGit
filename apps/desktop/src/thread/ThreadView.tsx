import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { ArrowUp } from "lucide-react";
import { isTextInput } from "../app/shortcuts";
import { KEYBOARD_HOME } from "../app/useKeyboardHome";
import { Button } from "../components/Button";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { ErrorNotice } from "../components/ErrorNotice";
import { ContextMenu, type ContextMenuAt } from "../components/Menu";
import { scrollerIn, turnPage } from "../components/scroller";
import { AtlasScene } from "../features/history/AtlasCell";
import type { GraphRow } from "../features/history/graphLayout";
import { MAX_DRAWN_LANES, branchInk, contentLeftFor, laneWidthFor } from "../features/history/lines";
import { isCurrent } from "../features/history/RefNames";
import type { IpcError } from "../services/ipc";
import { useLogPages, usePrefetchCommit, useRefs, useRepositoryStatus, type LogFilters } from "../services/queries";
import type { HeadState, LogPage, RefEntry, StatusSnapshot } from "../services/types";
import { askGit } from "../stores/gitAction";
import { leadFor, rowHeightFor, usePreferences } from "../stores/preferences";
import { useUi } from "../stores/ui";
import { LOOSE_END, oidOf, useWorkspace, type NodeId } from "../stores/workspace";
import { BranchesHere } from "./BranchesHere";
import type { MessageFields } from "./CommitForm";
import { CommitPage } from "./CommitPage";
import { CommitRow } from "./CommitRow";
import { commitItems } from "./commitItems";
import { FolderMissing } from "./FolderMissing";
import { THREAD_ID } from "./focusThread";
import { NowRow } from "./NowRow";
import { OpenPage } from "./OpenPage";
import { OperationBanner } from "./OperationBanner";
import { ReviewStream } from "./ReviewStream";
import { parseThreadSearch } from "./searchQuery";
import { ThreadEnd } from "./ThreadEnd";
import { useThreadModel, type ThreadModel, type ThreadRowModel } from "./threadModel";
import { rowTop, useThreadWindow } from "./threadWindow";
import { useCommitComposer, type CommitComposer } from "./useCommitComposer";
import { useComposerTriggers } from "./useComposerTriggers";
import { useLanding } from "./useLanding";
import { isWithinDay, useThreadReveal } from "./useThreadReveal";
import { useThreadScrollAnchor } from "./useThreadScrollAnchor";

const SEARCH_DEBOUNCE_MS = 300;
/** On the map, history is read further ahead so forks and merges have context. */
const MAP_PREFETCH = 900;
/** Left edge of the text when there are no lines beside it. */
const SEARCH_LEFT = 20;
/** What a search found, beside a page: there is no line to follow, so the names stay in sight. */
const FOUND_WIDTH = 300;
const NO_REFS: readonly RefEntry[] = [];
const NO_PAGES: readonly LogPage[] = [];

/**
 * The repository: the next commit in the first row, then the history, newest
 * first. What is opened lies beside the lines, which stay in sight and lead on
 * to the next commit. The map shows only branches, tags, forks and merges.
 */
export function ThreadView({ repositoryId }: { repositoryId: number }) {
  const status = useRepositoryStatus(repositoryId);
  const closeRepository = useWorkspace((state) => state.closeRepository);
  // While the folder is looked for again there is no answer yet, and the last one stays.
  const [missing, setMissing] = useState<boolean>(false);
  const nowMissing: boolean = status.isError ? status.error.kind === "invalid_path" : missing && !status.isSuccess;
  if (nowMissing !== missing) setMissing(nowMissing);
  if (nowMissing) return <FolderMissing repositoryId={repositoryId} busy={status.isFetching} />;
  if (status.data !== undefined) {
    return (
      <>
        {status.isError && <OutOfDate error={status.error} onAgain={() => void status.refetch()} />}
        <Thread repositoryId={repositoryId} status={status.data} />
      </>
    );
  }
  if (!status.isError) return <p className="rg-late p-8 text-fg-muted">Reading the repository…</p>;
  return (
    <div className="p-6">
      <ErrorNotice
        title="RustGit cannot read this repository"
        error={status.error}
        actions={
          <>
            <Button onClick={() => void status.refetch()}>Try again</Button>
            <Button onClick={closeRepository}>Choose another repository</Button>
          </>
        }
      />
    </div>
  );
}

/** What was read before stays on the screen, and this says that it may not be true any more. */
function OutOfDate({ error, onAgain }: { error: IpcError; onAgain: () => void }) {
  return (
    <div role="alert" className="mx-3 mt-3 flex shrink-0 items-center gap-4 rounded-lg bg-del py-1 pr-1 pl-4">
      <p title={error.message} className="min-w-0 flex-1 truncate">
        <strong className="text-del-ink">What you see may be out of date.</strong> {error.message}
      </p>
      <Button variant="text" onClick={onAgain}>
        Try again
      </Button>
    </div>
  );
}

function Thread({ repositoryId, status }: { repositoryId: number; status: StatusSnapshot }) {
  const refs = useRefs(repositoryId);
  const zoom = usePreferences((state) => state.zoom);
  const personality = usePreferences((state) => state.personality);
  const atlas: boolean = usePreferences((state) => state.graph) === "atlas";
  const rowHeight: number = rowHeightFor(personality);
  const search: string = useUi((state) => state.search);
  const setSearch = useUi((state) => state.setSearch);
  const goTo = useUi((state) => state.revealCommit);
  const focus: NodeId | null = useWorkspace((state) => state.focus);
  const unfolded: NodeId | null = useWorkspace((state) => state.unfolded);
  const setFocus = useWorkspace((state) => state.setFocus);
  const toggleUnfold = useWorkspace((state) => state.toggleUnfold);
  const unfold = useWorkspace((state) => state.unfold);
  const composer: CommitComposer = useCommitComposer(repositoryId, status);
  const container = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const summaryInput = useRef<HTMLInputElement>(null);
  const message = useRef<MessageFields>({ summary: null, description: null });

  /** Opened with the keyboard, the changes take it over at once. */
  const byKeyboard = useRef<boolean>(false);
  /** Somebody goes from commit to commit, and what they pass by is not worth reading from Git. */
  const [passing, setPassing] = useState<boolean>(false);
  const resetByKeyboard = useCallback((): void => {
    byKeyboard.current = false;
    setPassing(false);
  }, []);

  const [debounced, setDebounced] = useState<string>(search.trim());
  useEffect(() => {
    const timer: number = window.setTimeout(() => setDebounced(search.trim()), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [search]);
  const searching: boolean = debounced !== "";
  const lead: number = searching ? 0 : leadFor(personality);
  const map: boolean = zoom === "map" && !searching;
  // Plain words search messages; author:, since:, until: and branch: narrow the history.
  const filters: LogFilters = useMemo(() => parseThreadSearch(debounced), [debounced]);
  const log = useLogPages(repositoryId, filters);
  const headOid: string | null = status.branch.oid;
  const head: HeadState | undefined = refs.data?.head;
  const model: ThreadModel = useThreadModel({ pages: log.data?.pages ?? NO_PAGES, refs: refs.data?.refs ?? NO_REFS, head, headOid, map, searching });
  const { rows, indexById, headIndex, loaded } = model;

  const lanes: number = Math.min(MAX_DRAWN_LANES, model.lanes);
  const laneWidth: number = laneWidthFor(lanes);
  const contentLeft: number = searching ? SEARCH_LEFT : contentLeftFor(lanes, laneWidth);
  /** The next commit follows the one that is checked out. */
  const linked: boolean = headIndex > 0 && !searching;

  // Conflicts that are gone take what was written to resolve them with them.
  useEffect(() => {
    // Also of files that are resolved: their conflict can be opened again.
    useUi.getState().keepConflictDrafts(repositoryId, [...status.files.filter((file) => file.conflicted).map((file) => file.path), ...(status.resolved ?? [])]);
  }, [repositoryId, status]);

  // Nothing is left to look at after a commit that took everything, or when a merge is over: the history comes back, with what is new on top.
  const committed = composer.done;
  useEffect(() => {
    if (committed !== null && committed.status.files.length === 0 && useWorkspace.getState().unfolded === LOOSE_END) {
      resetByKeyboard();
      unfold(null);
    }
  }, [committed, unfold, resetByKeyboard]);
  const underWay = useRef<boolean>(status.inProgress !== "none");
  useEffect(() => {
    const over: boolean = underWay.current && status.inProgress === "none";
    underWay.current = status.inProgress !== "none";
    if (over && status.files.length === 0 && useWorkspace.getState().unfolded === LOOSE_END) {
      resetByKeyboard();
      unfold(null);
    }
  }, [status, unfold, resetByKeyboard]);

  // What went wrong with a commit is explained beside the changes.
  const needsAnswer: boolean = composer.mutation.error !== null || (composer.refused && composer.identityMissing);
  useEffect(() => {
    if (needsAnswer) {
      resetByKeyboard();
      unfold(LOOSE_END);
    }
  }, [needsAnswer, unfold, resetByKeyboard]);

  // Return focus to the thread when an open page auto-closes (commit, finished operation, disappeared commit),
  // without stealing focus from inputs outside the thread stage (such as search).
  const wasUnfolded = useRef<NodeId | null>(unfolded);
  useEffect(() => {
    const closed: boolean = wasUnfolded.current !== null && unfolded === null;
    wasUnfolded.current = unfolded;
    if (!closed) return;
    byKeyboard.current = false;
    const active: Element | null = document.activeElement;
    if (active === null || active === document.body || stage.current?.contains(active) === true) {
      container.current?.focus({ preventScroll: true });
    }
  }, [unfolded]);

  const { start, end, totalHeight, viewport, ensureVisible, scrollBy } = useThreadWindow(container, rows.length, rowHeight, lead);

  const [scrolledDown, setScrolledDown] = useState<boolean>(false);
  useEffect(() => {
    const element: HTMLDivElement | null = container.current;
    if (element === null) return;
    const onScroll = (): void => setScrolledDown(element.scrollTop > 400);
    onScroll();
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => element.removeEventListener("scroll", onScroll);
  }, []);
  const scrollToTop = (): void => {
    setFocus(rows[0]?.id ?? LOOSE_END);
    if (container.current === null) return;
    container.current.scrollTop = 0;
    container.current.focus({ preventScroll: true });
  };

  // What is open. It stays open while its row is looked for, after a search for example.
  const unfoldedIndex: number = unfolded === null ? -1 : (indexById.get(unfolded) ?? -1);
  const found: ThreadRowModel | undefined = rows[unfoldedIndex];
  const [lastOpen, setLastOpen] = useState<ThreadRowModel | undefined>(found);
  if (found !== undefined && found !== lastOpen) setLastOpen(found);
  const open: ThreadRowModel | undefined = found ?? (unfolded !== null && lastOpen?.id === unfolded ? lastOpen : undefined);

  const focusIndex: number = focus === null ? -1 : (indexById.get(focus) ?? -1);
  const view: string = `${zoom} ${debounced}`;
  const { hasNextPage, isFetching, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = log;

  const { marked } = useThreadReveal({
    container,
    model,
    rows,
    indexById,
    loaded,
    headOid,
    zoom,
    map,
    searching,
    search,
    debounced,
    focus,
    focusIndex,
    unfolded,
    unfoldedIndex,
    rowHeight,
    lead,
    hasNextPage,
    isFetching,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
    setDebounced,
    setFocus,
    unfold,
    scrollBy,
    onProgrammaticUnfold: resetByKeyboard,
  });

  // A commit that lands on top glides in. Commits that arrive above the rows on screen do not move them.
  const commits = useRef<HTMLDivElement>(null);
  useLanding(commits, { view, rowHeight, first: rows[searching ? 0 : 1]?.id ?? null, indexById });
  useThreadScrollAnchor({ container, rows, indexById, view, searching, rowHeight, lead, viewport, focus, focusIndex, unfolded, ensureVisible, scrollBy });

  // The commit the focus rests on is read ahead, so that it opens complete.
  usePrefetchCommit(repositoryId, focus === null ? null : oidOf(focus));

  // Page in history as the end approaches (further ahead on the map).
  useEffect(() => {
    const wantMore: boolean = end >= rows.length - 60 || (map && loaded < MAP_PREFETCH);
    if (wantMore && hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [end, rows.length, map, loaded, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

  // A repository that was just opened has the keyboard, unless something else has.
  useEffect(() => {
    // Without a ring: the first row would look like the field in it.
    if (document.activeElement === null || document.activeElement === document.body) container.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
  }, []);

  const firstMounted: boolean = start === 0 && rows[0]?.kind === "now";
  const { startWriting, setWriteNext } = useComposerTriggers({
    composer,
    status,
    unfolded,
    firstMounted,
    message,
    summaryInput,
    setSearch,
    setDebounced,
    setFocus,
    unfold,
    onProgrammaticUnfold: resetByKeyboard,
  });

  const close = useCallback((): void => {
    resetByKeyboard();
    unfold(null);
    container.current?.focus({ preventScroll: true });
  }, [unfold, resetByKeyboard]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    // Copying, zooming and the like are not for the history, and keys in the field of the first row belong to it.
    if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented || event.target !== event.currentTarget) return;
    const reading: boolean = unfolded !== null;
    const current: number = focusIndex < 0 ? 0 : focusIndex;
    const page: number = Math.max(1, Math.floor(viewport / rowHeight) - 1);
    const move = (index: number): void => {
      const row = rows[Math.max(0, Math.min(rows.length - 1, index))];
      if (row === undefined || row.id === focus) return;
      if (!reading) return setFocus(row.id);
      byKeyboard.current = false;
      setPassing(true);
      unfold(row.id);
    };
    const row: ThreadRowModel | undefined = rows[current];
    // With a page open, these keys turn it.
    if (reading && turnPage(scrollerIn(stage.current), event.key, event.shiftKey)) {
      event.preventDefault();
      return;
    }
    switch (event.key) {
      case "ArrowDown":
        // The first one, when the last commit that had the keyboard is not shown.
        move(focusIndex + 1);
        break;
      case "ArrowUp":
        move(current - 1);
        break;
      case "PageDown":
        move(current + page);
        break;
      case "PageUp":
        move(current - page);
        break;
      case "Home":
        move(0);
        break;
      case "End":
        move(rows.length - 1);
        break;
      case "Enter":
      case "ArrowRight":
        if (row === undefined) return;
        byKeyboard.current = true;
        setPassing(false);
        if (unfolded !== row.id) unfold(row.id);
        else enterPage(stage.current);
        break;
      case "ArrowLeft":
      case "Escape":
        if (unfolded === null) return;
        resetByKeyboard();
        unfold(null);
        break;
      case "c":
        startWriting();
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  /** Keys that nothing in the page has taken. */
  const onPageKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
    if (event.key === "Escape") close();
    else if (event.key === "c" && !isTextInput(event.target)) startWriting();
    else return;
    event.preventDefault();
  };

  const onRowClick = useCallback(
    (node: NodeId): void => {
      resetByKeyboard();
      toggleUnfold(node);
    },
    [toggleUnfold, resetByKeyboard],
  );

  const [menu, setMenu] = useState<ContextMenuAt | null>(null);
  const onContextMenu = (event: MouseEvent<HTMLDivElement>): void => {
    // The menu key asks for the row that has the keyboard.
    const keyboard: boolean = event.target === container.current;
    const element: HTMLElement | null = keyboard
      ? document.getElementById(domId(focus ?? ""))
      : (event.target as Element).closest<HTMLElement>("[data-row]");
    const row: ThreadRowModel | undefined = rows[indexById.get(element?.dataset.row ?? "") ?? -1];
    if (element === null || row?.kind !== "commit") return;
    event.preventDefault();
    setFocus(row.id);
    const rect: DOMRect = element.getBoundingClientRect();
    setMenu({
      label: `Commit ${row.commit.oid.slice(0, 7)}`,
      at: keyboard ? { x: rect.left + contentLeft, y: rect.bottom } : { x: event.clientX, y: event.clientY },
      items: [
        { id: "open", label: unfolded === row.id ? "Close" : "Open", run: () => onRowClick(row.id) },
        { id: "copy", label: "Copy commit id", hint: row.commit.oid.slice(0, 7), run: () => void navigator.clipboard?.writeText(row.commit.oid) },
        ...commitItems(row.commit, head, headOid).map((item, index) => (index === 0 ? { ...item, group: true as const } : item)),
        ...(model.refs.get(row.commit.oid) ?? [])
          .filter((entry) => entry.kind !== "tag" && !isCurrent(entry, head))
          .slice(0, 6)
          .map((entry, index) => ({ id: entry.fullName, label: `Switch to ${entry.shortName}`, ...(index === 0 ? { group: true as const } : {}), run: () => askGit({ kind: "switch", name: entry.shortName }) })),
      ],
    });
  };

  const domIds: string | undefined = focusIndex >= start && focusIndex < end ? domId((rows[focusIndex] as ThreadRowModel).id) : undefined;
  const firstHeight: number = searching ? 0 : rowHeight + lead;
  const graphAt = (index: number): GraphRow | undefined => {
    const row: ThreadRowModel | undefined = rows[index];
    return row?.kind === "commit" ? row.graph : undefined;
  };
  /** Where the page begins that lies over the rows. */
  const pageLeft: number = searching ? FOUND_WIDTH : contentLeft;
  const showBackToTop: boolean = scrolledDown && open === undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <OperationBanner repositoryId={repositoryId} status={status} />
      <div ref={stage} className="relative min-h-0 flex-1">
        <div className="absolute inset-0 flex flex-col" style={{ width: searching && open !== undefined ? FOUND_WIDTH : undefined }}>
          {searching && (
            <p role="status" className="shrink-0 pt-3 pr-5 pb-1 text-fg-muted" style={{ paddingLeft: contentLeft }}>
              {log.isPending ? "Searching…" : log.isError ? "" : describeMatches(loaded, log.hasNextPage)}
            </p>
          )}
          <div
            ref={container}
            id={THREAD_ID}
            {...KEYBOARD_HOME}
            role="tree"
            aria-label={map ? "Map" : "History"}
            aria-description="Up and down move along the history. Enter opens and Escape closes. c writes the next commit."
            tabIndex={0}
            aria-activedescendant={domIds}
            onKeyDown={onKeyDown}
            onContextMenu={onContextMenu}
            className={`group/tree relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto outline-none [scrollbar-gutter:stable] ${open !== undefined && !searching ? "rg-rail" : ""} ${atlas ? "rg-atlas" : ""}`}
          >
            {/* As high as the history, and never lower than the window: the scenery fills all of it. */}
            <div className="relative min-h-full">
              {atlas && !searching && <AtlasScene width={contentLeft - 14} />}
              <div className="relative" style={{ height: totalHeight }}>
                {firstMounted && (
                  <NowRow
                    id={domId(LOOSE_END)}
                    count={rows.length}
                    height={firstHeight}
                    laneWidth={laneWidth}
                    contentLeft={contentLeft}
                    atlas={atlas}
                    linked={linked}
                    focused={focus === LOOSE_END}
                    unfolded={unfolded === LOOSE_END}
                    covered={open !== undefined}
                    status={status}
                    composer={composer}
                    summaryInput={summaryInput}
                    onToggle={() => onRowClick(LOOSE_END)}
                    onFocusRow={() => setFocus(LOOSE_END)}
                    onNext={() => {
                      onRowClick(LOOSE_END);
                      setWriteNext("description");
                    }}
                    onGoTo={goTo}
                  />
                )}
                {/* Below the first row, and never over it: what lands comes out from under it. */}
                <div className="absolute right-0 bottom-0 left-0 overflow-clip" style={{ top: firstHeight }}>
                  <div ref={commits} className="absolute top-0 right-0 left-0">
                    {rows.slice(start, end).map((row, offset) => {
                      const index: number = start + offset;
                      if (row.kind === "now") return null;
                      const docTop: number = rowTop(index, rowHeight, lead);
                      return (
                        <CommitRow
                          key={row.id}
                          id={domId(row.id)}
                          node={row.id}
                          top={docTop - firstHeight}
                          graphTop={docTop}
                          height={rowHeight}
                          position={index + 1}
                          count={rows.length}
                          commit={row.commit}
                          graph={row.graph}
                          above={graphAt(index - 1)}
                          below={graphAt(index + 1)}
                          hidden={row.hidden}
                          laneWidth={laneWidth}
                          contentLeft={contentLeft}
                          atlas={atlas}
                          head={index === headIndex}
                          headState={head}
                          refs={model.refs.get(row.commit.oid)}
                          map={map}
                          next={!linked || index > headIndex ? undefined : index === headIndex ? "top" : "full"}
                          narrow={searching && open !== undefined}
                          covered={open !== undefined && !searching}
                          focused={focus === row.id}
                          marked={marked !== null && isWithinDay(row.commit.authorTime, marked)}
                          unfolded={unfolded === row.id}
                          onToggle={onRowClick}
                        />
                      );
                    })}
                  </div>
                </div>
              </div>
              <div inert={open !== undefined && !searching} className="pr-5 pb-6" style={{ paddingLeft: contentLeft }}>
                <ThreadEnd
                  state={log.isPending ? "reading" : log.isError && loaded === 0 ? "failed" : isFetchNextPageError ? "stuck" : loaded === 0 ? (searching ? "no match" : "empty") : log.hasNextPage ? "more" : "all"}
                  error={log.error}
                  shallow={!searching && log.data?.pages.at(-1)?.shallow === true}
                  onRetry={() => void (isFetchNextPageError ? fetchNextPage() : log.refetch())}
                  onClear={() => setSearch("")}
                />
              </div>
            </div>
          </div>
        </div>

        {open !== undefined && (
          <OpenPage label={open.kind === "now" ? "Uncommitted changes" : `Commit ${open.commit.oid.slice(0, 7)}`} left={pageLeft} onClose={close} onKeyDown={onPageKeyDown}>
            {open.kind === "now" ? (
              <ReviewStream repositoryId={repositoryId} status={status} composer={composer} fields={message} focusOnOpen={byKeyboard.current} onGoTo={goTo} />
            ) : (
              <CommitPage
                // Another commit is another page: it starts at its top.
                key={open.id}
                repositoryId={repositoryId}
                commit={open.commit}
                refs={map ? NO_REFS : (model.refs.get(open.commit.oid) ?? NO_REFS)}
                head={head}
                headOid={headOid}
                ink={branchInk(open.graph, atlas)}
                passing={passing}
                onGoTo={goTo}
              >
                {map && <BranchesHere repositoryId={repositoryId} refs={model.refs.get(open.commit.oid) ?? NO_REFS} head={head} ink={branchInk(open.graph, atlas)} />}
              </CommitPage>
            )}
          </OpenPage>
        )}

        <button
          type="button"
          onClick={scrollToTop}
          aria-label="Back to top"
          title="Back to top"
          aria-hidden={!showBackToTop || undefined}
          tabIndex={showBackToTop ? 0 : -1}
          style={{ transform: showBackToTop ? "translate3d(0, 0, 0)" : "translate3d(0, 6px, 0)" }}
          className={`rg-key absolute right-6 bottom-4 z-20 flex h-7.5 w-8.5 items-center justify-center rounded-lg transition-[opacity,transform] ${showBackToTop ? "opacity-100" : "pointer-events-none opacity-0"}`}
        >
          <ArrowUp aria-hidden strokeWidth={2} className="size-4" />
        </button>
      </div>
      {composer.stageAllAsked !== null && (
        <ConfirmDialog
          title={`Stage ${composer.stageAllAsked === 1 ? "the changed file" : `all ${composer.stageAllAsked.toLocaleString("en")} files`} and commit?`}
          confirmLabel="Stage all and commit"
          busy={composer.busy}
          onCancel={() => composer.answerStageAll(false)}
          onConfirm={() => composer.answerStageAll(true)}
        >
          <p>Nothing is staged yet, and a commit takes only what is staged.</p>
        </ConfirmDialog>
      )}
      {menu !== null && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </div>
  );
}

/** Into the page that is open: to its files or, when it has none, to what scrolls. */
function enterPage(stage: HTMLElement | null): void {
  const page: HTMLElement | null = stage?.querySelector("section") ?? null;
  (page?.querySelector<HTMLElement>('[role="listbox"], [role="tree"]') ?? scrollerIn(page))?.focus({ preventScroll: true });
}

/** "12 commits found" */
function describeMatches(count: number, more: boolean): string {
  if (count === 0) return "";
  return `${count.toLocaleString("en")}${more ? " or more" : ""} ${count === 1 && !more ? "commit" : "commits"} found`;
}

function domId(node: NodeId): string {
  return `node-${node.replace(/[^a-z0-9]/gi, "-")}`;
}
