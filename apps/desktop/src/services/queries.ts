import { useEffect } from "react";
import {
  MutationCache,
  QueryClient,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type UseInfiniteQueryResult,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import { ipc, toIpcError, type IpcError } from "./ipc";
import type {
  ChangeTotals,
  CommandRecord,
  CommitContext,
  CommitDetails,
  CommitResult,
  ConflictResolution,
  ConflictVersions,
  FileDiff,
  FileStatus,
  HunkAction,
  IntegrationResult,
  GitInfo,
  LogPage,
  LogSearch,
  RefList,
  RepositoryEntry,
  Settings,
  StatusSnapshot,
  ThemePreference,
  UpdateCheckResult,
  WorkingDiffSide,
} from "./types";
import { useActivity } from "../stores/activity";
import { EMPTY_DRAFT, type CommitDraft } from "../stores/drafts";
import { notify } from "../stores/notices";
import { useUi } from "../stores/ui";

declare module "@tanstack/react-query" {
  interface Register {
    mutationMeta: {
      /** Human-readable operation name shown in the activity panel. */
      operation: string;
      /** Optional precise label computed from the mutation variables. */
      describe?: (variables: unknown) => string;
    };
  }
}

/** Filters for the history log. `revision` null walks every branch, remote branch and tag. */
export interface LogFilters {
  revision: string | null;
  search: LogSearch | null;
  /** Unix seconds, inclusive bounds. */
  since: number | null;
  until: number | null;
}

/** Commits per `log_page` request, and the most that the contract allows. */
export const LOG_PAGE_SIZE = 300;
export const LOG_PAGE_LIMIT = 1800;

// Every repository-scoped key starts with ["repositories", id], so a
// repository can be invalidated as a whole.
export const queryKeys = {
  gitInfo: ["git-info"] as const,
  settings: ["settings"] as const,
  updateCheck: ["update-check"] as const,
  repositories: ["repositories"] as const,
  commandHistory: ["command-history"] as const,
  repository: (repositoryId: number) => ["repositories", repositoryId] as const,
  status: (repositoryId: number) => ["repositories", repositoryId, "status"] as const,
  refs: (repositoryId: number) => ["repositories", repositoryId, "refs"] as const,
  logAll: (repositoryId: number) => ["repositories", repositoryId, "log"] as const,
  log: (repositoryId: number, filters: LogFilters) => ["repositories", repositoryId, "log", filters] as const,
  commit: (repositoryId: number, oid: string) => ["repositories", repositoryId, "commit", oid] as const,
  diffs: (repositoryId: number) => ["repositories", repositoryId, "diff"] as const,
  diff: (repositoryId: number, path: string, side: WorkingDiffSide, ignoreWhitespace: boolean) =>
    ["repositories", repositoryId, "diff", path, side, ignoreWhitespace] as const,
  totals: (repositoryId: number) => ["repositories", repositoryId, "totals"] as const,
  untrackedDirs: (repositoryId: number) => ["repositories", repositoryId, "untracked-dir"] as const,
  untrackedDir: (repositoryId: number, path: string) => ["repositories", repositoryId, "untracked-dir", path] as const,
  commitContext: (repositoryId: number) => ["repositories", repositoryId, "commit-context"] as const,
  /** Of the mutation that makes a commit, so that the key for it can show that it is at it. */
  commitMutation: (repositoryId: number) => ["commit", repositoryId] as const,
  remotes: (repositoryId: number) => ["repositories", repositoryId, "remotes"] as const,
  stashes: (repositoryId: number) => ["repositories", repositoryId, "stashes"] as const,
  worktrees: (repositoryId: number) => ["repositories", repositoryId, "worktrees"] as const,
};

/** Context lines for staging diffs; `apply_hunk` must receive the same value. */
export const DIFF_CONTEXT_LINES = 3;

/** Extracts a repository id from mutation variables when the variables carry one. */
function repositoryIdOf(variables: unknown): number | null {
  if (typeof variables === "number") {
    return variables;
  }
  if (typeof variables === "object" && variables !== null) {
    const id: unknown = (variables as Record<string, unknown>).id;
    return typeof id === "number" ? id : null;
  }
  return null;
}

/** What a merge, rebase, cherry-pick, revert or stash that stopped half way waits for; null for everything else. */
function openQuestion(data: unknown): string | null {
  const outcome = data as Partial<Extract<BranchOutcome, { kind: "integration" }>> | null | undefined;
  if (outcome?.kind !== "integration" || outcome.result?.outcome !== "conflicts") return null;
  const { conflicted, reason } = outcome.result;
  return conflicted.length > 0 ? `Conflicts in ${conflicted.join(", ")}` : (reason ?? "");
}

export function createQueryClient(): QueryClient {
  // Assigned below; callbacks only run after construction.
  let client: QueryClient | null = null;
  // Every labelled mutation is an operation the user started; record its real outcome.
  const mutationCache: MutationCache = new MutationCache({
    onMutate: (variables, mutation) => {
      const label: string | undefined = mutation.meta?.describe?.(variables) ?? mutation.meta?.operation;
      if (label !== undefined) {
        useActivity.getState().started(mutation.mutationId, label, repositoryIdOf(variables));
      }
    },
    onSettled: (data, error, _variables, _context, mutation) => {
      if (mutation.meta?.operation !== undefined) {
        const failure: IpcError | null = error === null ? null : toIpcError(error);
        useActivity
          .getState()
          .finished(mutation.mutationId, failure === null ? null : { kind: failure.kind, message: failure.message }, Date.now(), openQuestion(data));
      }
      // Any mutation may have run Git commands.
      void client?.invalidateQueries({ queryKey: queryKeys.commandHistory });
    },
  });

  client = new QueryClient({
    mutationCache,
    defaultOptions: {
      queries: {
        // Data changes through user actions or filesystem events, never through timers or focus switches.
        staleTime: 30_000,
        // Keep inactive queries from pinning large parsed diff/log heaps on low-RAM machines.
        gcTime: 90_000,
        retry: false,
        refetchOnWindowFocus: false,
        // Git works without a network, so nothing here waits for one.
        networkMode: "always",
      },
      mutations: { retry: false, networkMode: "always" },
    },
  });
  followStatus(client);
  return client;
}

/**
 * Git commands the backend ran (redacted), newest last from the backend;
 * fetched only while the activity panel shows them.
 */
export function useCommandHistory(repositoryId: number | null, enabled: boolean): UseQueryResult<CommandRecord[], IpcError> {
  return useQuery({
    queryKey: [...queryKeys.commandHistory, repositoryId],
    queryFn: () => ipc.commandHistory({ repositoryId }),
    enabled,
    staleTime: 0,
  });
}

export function useGitInfo(): UseQueryResult<GitInfo, IpcError> {
  return useQuery({ queryKey: queryKeys.gitInfo, queryFn: ipc.gitInfo, staleTime: Infinity });
}

export function useSettings(): UseQueryResult<Settings, IpcError> {
  return useQuery({ queryKey: queryKeys.settings, queryFn: ipc.getSettings, staleTime: Infinity });
}

export function useSetTheme(): UseMutationResult<Settings, IpcError, ThemePreference> {
  const client: QueryClient = useQueryClient();
  return useMutation({
    mutationFn: ipc.setTheme,
    meta: { operation: "Change theme" },
    onSuccess: (settings: Settings) => client.setQueryData(queryKeys.settings, settings),
  });
}

export function useRepositories(): UseQueryResult<RepositoryEntry[], IpcError> {
  return useQuery({ queryKey: queryKeys.repositories, queryFn: ipc.listRepositories });
}

export function useRepositoryStatus(repositoryId: number | null): UseQueryResult<StatusSnapshot, IpcError> {
  return useQuery({
    queryKey: queryKeys.status(repositoryId ?? -1),
    queryFn: () => ipc.repositoryStatus(repositoryId ?? -1),
    enabled: repositoryId !== null,
    staleTime: 5_000,
  });
}

/** Mutations that change the repository list all refresh it on success. */
function useRepositoryListMutation<TVariables, TResult>(
  operation: string,
  mutationFn: (variables: TVariables) => Promise<TResult>,
): UseMutationResult<TResult, IpcError, TVariables> {
  const client: QueryClient = useQueryClient();
  return useMutation({
    mutationFn,
    meta: { operation },
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.repositories, exact: true }),
  });
}

export const useAddRepository = () => useRepositoryListMutation("Add repository", ipc.addRepository);
export const useInitRepository = () => useRepositoryListMutation("Create repository", ipc.initRepository);
export const useOpenRepository = () => useRepositoryListMutation("Open repository", ipc.openRepository);
export const useRemoveRepository = () => useRepositoryListMutation("Remove repository from list", ipc.removeRepository);
export const useSetRepositoryPinned = () =>
  useRepositoryListMutation("Change repository pin", ({ id, pinned }: { id: number; pinned: boolean }) =>
    ipc.setRepositoryPinned(id, pinned),
  );

export function useRefs(repositoryId: number | null): UseQueryResult<RefList, IpcError> {
  return useQuery({
    queryKey: queryKeys.refs(repositoryId ?? -1),
    queryFn: () => ipc.listRefs(repositoryId ?? -1),
    enabled: repositoryId !== null,
    staleTime: 10_000,
  });
}

export interface LogPageParam {
  skip: number;
  cursor?: string[] | null;
  /** Commits on this page; `LOG_PAGE_SIZE` when it is not given. */
  limit?: number;
}

/** Joins the loaded pages into as few as possible. The commits stay the same. */
export function joinPages(data: InfiniteData<LogPage, LogPageParam>): InfiniteData<LogPage, LogPageParam> {
  const last: LogPage | undefined = data.pages[data.pages.length - 1];
  if (last === undefined || data.pages.length === 1) return data;
  const commits = data.pages.flatMap((page) => page.commits);
  const pages: LogPage[] = [];
  const pageParams: LogPageParam[] = [];
  for (let skip = 0; skip < Math.max(1, commits.length); skip += LOG_PAGE_LIMIT) {
    const part = commits.slice(skip, skip + LOG_PAGE_LIMIT);
    pages.push(skip + LOG_PAGE_LIMIT >= commits.length ? { ...last, commits: part } : { commits: part, hasMore: true });
    pageParams.push({ skip, cursor: null, limit: Math.max(1, Math.ceil(part.length / LOG_PAGE_SIZE)) * LOG_PAGE_SIZE });
  }
  return { pages, pageParams };
}

/**
 * Reads the history again after something changed it: all that is loaded, so
 * that nobody is thrown back to the top, but in as few requests as possible.
 */
export function reloadLog(client: QueryClient, repositoryId: number): Promise<void> {
  client.setQueriesData<InfiniteData<LogPage, LogPageParam>>({ queryKey: queryKeys.logAll(repositoryId) }, (existing) => (existing === undefined ? existing : joinPages(existing)));
  return client.invalidateQueries({ queryKey: queryKeys.logAll(repositoryId) });
}

/** Reads the lists of new folders again that one of these files is in. */
function refreshFolders(client: QueryClient, repositoryId: number, paths: readonly string[]): void {
  void client.invalidateQueries({
    queryKey: queryKeys.untrackedDirs(repositoryId),
    predicate: ({ queryKey }) => paths.some((path) => path.startsWith(queryKey[3] as string)),
  });
}

/** Reads again what is open of files that were edited. */
export function refreshPaths(client: QueryClient, repositoryId: number, paths: readonly string[]): void {
  const edited: ReadonlySet<string> = new Set(paths);
  void client.invalidateQueries({ queryKey: queryKeys.diffs(repositoryId), predicate: ({ queryKey }) => edited.has(queryKey[3] as string) });
  refreshFolders(client, repositoryId, paths);
}

/** What Git says about a file. As long as that stays the same and nobody edits the file, so do its diffs. */
function signature(file: FileStatus): string {
  return [file.staged, file.unstaged, file.conflicted, file.originalPath, file.untrackedCount, file.indexId].join("|");
}

/** The files that Git says something else about now, with what it says; null when they are not changed any more. */
function changedFiles(before: StatusSnapshot, after: StatusSnapshot): Map<string, FileStatus | null> {
  const known: Map<string, string> = new Map(before.files.map((file) => [file.path, signature(file)]));
  const changed: Map<string, FileStatus | null> = new Map();
  for (const file of after.files) {
    // What is staged is compared with the last commit.
    const otherBase: boolean = file.staged !== null && before.branch.oid !== after.branch.oid;
    if (otherBase || known.get(file.path) !== signature(file)) changed.set(file.path, file);
    known.delete(file.path);
  }
  for (const path of known.keys()) changed.set(path, null);
  return changed;
}

/**
 * Every open diff is a Git process or two. So whenever the status of a repository
 * is replaced, by whatever, only those diffs are read again that have changed.
 */
function followStatus(client: QueryClient): void {
  const last: Map<string, StatusSnapshot> = new Map();
  client.getQueryCache().subscribe((event) => {
    const { queryKey, queryHash, state } = event.query;
    if (queryKey[0] !== "repositories" || queryKey[2] !== "status") return;
    if (event.type === "removed") last.delete(queryHash);
    if (event.type !== "updated" || event.action.type !== "success") return;
    const before: StatusSnapshot | undefined = last.get(queryHash);
    const after = state.data as StatusSnapshot;
    last.set(queryHash, after);
    if (before === undefined || before === after) return;
    const changed = changedFiles(before, after);
    if (changed.size === 0) return;
    const repositoryId = queryKey[1] as number;
    // A side that is not there any more is only marked, for when it comes back.
    const diffs = queryKeys.diffs(repositoryId);
    void client.invalidateQueries({ queryKey: diffs, predicate: (query) => changed.has(query.queryKey[3] as string), refetchType: "none" });
    void client.refetchQueries({
      queryKey: diffs,
      type: "active",
      predicate: (query) => {
        const file: FileStatus | null | undefined = changed.get(query.queryKey[3] as string);
        if (file == null) return false;
        const side = query.queryKey[4] as WorkingDiffSide | "conflict";
        return side === "conflict" ? file.conflicted : file[side] !== null;
      },
    });
    refreshFolders(client, repositoryId, [...changed.keys()]);
  });
}

/**
 * Paged history. Pages are requested on demand (never the whole log), and
 * unchanged page objects keep their identity across refetches (structural
 * sharing), which the incremental graph layout relies on.
 */
export function useLogPages(
  repositoryId: number,
  filters: LogFilters,
): UseInfiniteQueryResult<InfiniteData<LogPage, LogPageParam>, IpcError> {
  return useInfiniteQuery({
    queryKey: queryKeys.log(repositoryId, filters),
    initialPageParam: { skip: 0, cursor: null } as LogPageParam,
    queryFn: ({ pageParam }) =>
      ipc.logPage({
        id: repositoryId,
        revisions: filters.revision === null ? null : [filters.revision],
        skip: pageParam.skip,
        limit: pageParam.limit ?? LOG_PAGE_SIZE,
        cursor: pageParam.cursor ?? null,
        search: filters.search,
        since: filters.since,
        until: filters.until,
      }),
    getNextPageParam: (lastPage: LogPage, pages: LogPage[], lastParam: LogPageParam): LogPageParam | undefined =>
      lastPage.hasMore
        ? {
            skip: pages.reduce((count: number, page: LogPage) => count + page.commits.length, 0),
            cursor: lastPage.nextCursor ?? null,
            // Beyond a page of the largest size comes another one: see joinPages.
            ...(lastParam.limit === LOG_PAGE_LIMIT ? { limit: LOG_PAGE_LIMIT } : {}),
          }
        : undefined,
    // Filesystem watcher / head & ref mutations invalidate immediately; avoid multi-page refetch storms on focus.
    staleTime: 60_000,
    gcTime: 90_000,
  });
}

/** `now` is false while somebody only passes by: what is known already is there, and nothing is asked. */
export function useCommitDetails(repositoryId: number, oid: string, now: boolean = true): UseQueryResult<CommitDetails, IpcError> {
  return useQuery({
    queryKey: queryKeys.commit(repositoryId, oid),
    queryFn: () => ipc.commitDetails(repositoryId, oid),
    enabled: now,
    // A commit id names immutable content.
    staleTime: Infinity,
    gcTime: 90_000,
  });
}

/** Reads a commit before it is opened: after `oid` has been the same for a moment, so not while an arrow key is held. */
export function usePrefetchCommit(repositoryId: number, oid: string | null): void {
  const client: QueryClient = useQueryClient();
  useEffect(() => {
    if (oid === null) return;
    const timer: number = window.setTimeout(
      () => void client.prefetchQuery({ queryKey: queryKeys.commit(repositoryId, oid), queryFn: () => ipc.commitDetails(repositoryId, oid), staleTime: Infinity }),
      120,
    );
    return () => window.clearTimeout(timer);
  }, [client, repositoryId, oid]);
}

/** Lines added and removed per file, on one side: in what is staged, or in what is not. */
export function useTotals(repositoryId: number, side: WorkingDiffSide): UseQueryResult<ChangeTotals, IpcError> {
  return useQuery({
    queryKey: [...queryKeys.totals(repositoryId), side],
    queryFn: () => ipc.changeTotals(repositoryId, side),
    staleTime: 5_000,
  });
}

export function useSetCommitIdentity(
  repositoryId: number,
): UseMutationResult<CommitContext, IpcError, { name: string; email: string }> {
  const client: QueryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ name, email }: { name: string; email: string }) => ipc.setCommitIdentity(repositoryId, name, email),
    meta: { operation: "Save Git identity" },
    onSuccess: (context: CommitContext) => client.setQueryData(queryKeys.commitContext(repositoryId), context),
    onError: () => {
      void client.invalidateQueries({ queryKey: queryKeys.commitContext(repositoryId) });
    },
  });
}

export function useCommitContext(repositoryId: number): UseQueryResult<CommitContext, IpcError> {
  return useQuery({ queryKey: queryKeys.commitContext(repositoryId), queryFn: () => ipc.commitContext(repositoryId) });
}

export type StagingRequest =
  | { kind: "stage"; paths: string[] }
  | { kind: "unstage"; paths: string[] }
  | { kind: "stage_all" }
  | { kind: "unstage_all" }
  | { kind: "discard"; paths: string[] }
  | {
      kind: "hunk";
      path: string;
      /** The old name of a renamed file. */
      originalPath: string | null;
      side: WorkingDiffSide;
      action: HunkAction;
      hunkId: string;
      lineIndices: number[] | null;
    };

/** Activity label for a staging request, e.g. "Stage 3 lines". */
export function describeStaging(request: StagingRequest): string {
  const files = (count: number): string => (count === 1 ? "file" : `${count} files`);
  switch (request.kind) {
    case "stage":
      return `Stage ${files(request.paths.length)}`;
    case "unstage":
      return `Unstage ${files(request.paths.length)}`;
    case "stage_all":
      return "Stage all";
    case "unstage_all":
      return "Unstage all";
    case "discard":
      return `Discard changes in ${files(request.paths.length)}`;
    case "hunk": {
      const what: string =
        request.lineIndices === null ? "hunk" : `${request.lineIndices.length} line${request.lineIndices.length === 1 ? "" : "s"}`;
      const verb: string = request.action === "stage" ? "Stage" : request.action === "unstage" ? "Unstage" : "Discard";
      return `${verb} ${what}`;
    }
  }
}

/**
 * All index and working-tree changes. The returned status replaces the
 * cached one (it is the repository's state after the change); diffs, totals
 * and commit context are refetched. Nothing is updated optimistically.
 */
export function useStaging(repositoryId: number): UseMutationResult<StatusSnapshot, IpcError, StagingRequest> {
  const client: QueryClient = useQueryClient();
  return useMutation({
    // Quick clicks on several files wait for each other: Git allows one change of its index at a time.
    scope: { id: `staging-${repositoryId}` },
    mutationFn: (request: StagingRequest): Promise<StatusSnapshot> => {
      switch (request.kind) {
        case "stage":
          return ipc.stagePaths(repositoryId, request.paths);
        case "unstage":
          return ipc.unstagePaths(repositoryId, request.paths);
        case "stage_all":
          return ipc.stageAll(repositoryId);
        case "unstage_all":
          return ipc.unstageAll(repositoryId);
        case "discard":
          return ipc.discardPaths(repositoryId, request.paths);
        case "hunk":
          return ipc.applyHunk({
            id: repositoryId,
            path: request.path,
            originalPath: request.originalPath,
            side: request.side,
            action: request.action,
            hunkId: request.hunkId,
            lineIndices: request.lineIndices,
            contextLines: DIFF_CONTEXT_LINES,
          });
      }
    },
    meta: { operation: "Change staging", describe: (variables: unknown) => describeStaging(variables as StagingRequest) },
    onSuccess: (status: StatusSnapshot) => client.setQueryData(queryKeys.status(repositoryId), status),
    onSettled: (_data, error, request) => {
      void client.invalidateQueries({ queryKey: queryKeys.totals(repositoryId) });
      if (error !== null) {
        // After a failure (for example a stale diff) nothing that is cached can be relied on.
        void client.invalidateQueries({ queryKey: queryKeys.status(repositoryId) });
        void client.invalidateQueries({ queryKey: queryKeys.diffs(repositoryId) });
        void client.invalidateQueries({ queryKey: queryKeys.untrackedDirs(repositoryId) });
      } else if (request.kind === "hunk" && request.action === "discard") {
        // The diffs follow the status, but this changes only the file.
        refreshPaths(client, repositoryId, [request.path]);
      }
    },
  });
}

/** A commit to make, and the draft it is made from. */
export interface CommitRequest {
  message: string;
  amend: boolean;
  sent: CommitDraft;
}

export function useCreateCommit(repositoryId: number): UseMutationResult<CommitResult, IpcError, CommitRequest> {
  const client: QueryClient = useQueryClient();
  return useMutation({
    mutationKey: queryKeys.commitMutation(repositoryId),
    mutationFn: ({ message, amend }: CommitRequest) => ipc.createCommit(repositoryId, message, amend),
    meta: {
      operation: "Commit",
      describe: (variables: unknown) => ((variables as CommitRequest).amend ? "Amend commit" : "Commit"),
    },
    onSuccess: async (result: CommitResult, { sent }: CommitRequest) => {
      // Here and not where the button is: hooks take time, and meanwhile another repository may be open or the next message begun.
      const { commitDrafts, setCommitDraft } = useUi.getState();
      const now: CommitDraft | undefined = commitDrafts[repositoryId];
      if (now === undefined || (now.summary === sent.summary && now.description === sent.description)) setCommitDraft(repositoryId, EMPTY_DRAFT);
      else if (now.amend !== null) setCommitDraft(repositoryId, { ...now, amend: null, before: null });
      // Wait for the history, so that the loose end empties in the moment in which the new row lands.
      void client.invalidateQueries({ queryKey: queryKeys.refs(repositoryId) });
      await reloadLog(client, repositoryId);
      client.setQueryData(queryKeys.status(repositoryId), result.status);
    },
    onSettled: (_data, error) => {
      void client.invalidateQueries({ queryKey: queryKeys.totals(repositoryId) });
      // Hooks may have changed files before one of them refused.
      if (error !== null) void client.invalidateQueries({ queryKey: queryKeys.diffs(repositoryId) });
      void client.invalidateQueries({ queryKey: queryKeys.commitContext(repositoryId) });
    },
  });
}

/** A file whose diff sections are needed by the review stream. */
export interface DiffRequest {
  path: string;
  originalPath: string | null;
  sides: WorkingDiffSide[];
}

/**
 * Diffs for every expanded file in the review stream, both sides as needed.
 * Results come back in request order, `undefined` while loading.
 */
export function useFileDiffs(
  repositoryId: number,
  requests: readonly DiffRequest[],
  ignoreWhitespace: boolean,
): Array<UseQueryResult<FileDiff, IpcError>> {
  const flat = requests.flatMap((request) => request.sides.map((side) => ({ ...request, side })));
  return useQueries({
    queries: flat.map((request) => ({
      queryKey: queryKeys.diff(repositoryId, request.path, request.side, ignoreWhitespace),
      queryFn: () =>
        ipc.fileDiff({
          id: repositoryId,
          path: request.path,
          originalPath: request.originalPath,
          side: request.side,
          ignoreWhitespace,
          contextLines: DIFF_CONTEXT_LINES,
        }),
      staleTime: 5_000,
    })),
  }) as Array<UseQueryResult<FileDiff, IpcError>>;
}

export function useCommitFileDiff(
  repositoryId: number,
  oid: string,
  path: string | null,
  originalPath: string | null,
): UseQueryResult<FileDiff, IpcError> {
  return useQuery({
    queryKey: [...queryKeys.commit(repositoryId, oid), "diff", path ?? ""],
    queryFn: () => ipc.commitFileDiff({ id: repositoryId, oid, path: path ?? "", originalPath }),
    enabled: path !== null,
    // A commit's diff never changes.
    staleTime: Infinity,
    gcTime: 90_000,
  });
}

export type BranchRequest =
  /** With a `stash`, the uncommitted changes go into one of that name first. */
  | { kind: "checkout"; name: string; stash: string | null }
  | { kind: "create"; name: string; startPoint: string | null; checkout: boolean }
  | { kind: "rename"; from: string; to: string }
  /** `was`: its last commit, for the activity list. */
  | { kind: "delete"; name: string; force: boolean; was: string | null }
  | { kind: "set_upstream"; name: string; upstream: string | null }
  | { kind: "merge"; source: string }
  | { kind: "rebase"; onto: string }
  | { kind: "cherry_pick"; oid: string }
  | { kind: "revert"; oid: string }
  | { kind: "continue" }
  | { kind: "skip" }
  | { kind: "abort" };

export function describeBranchRequest(request: BranchRequest): string {
  switch (request.kind) {
    case "checkout":
      return `Switch to ${request.name}`;
    case "create":
      return `Create branch ${request.name}`;
    case "rename":
      return `Rename ${request.from} to ${request.to}`;
    case "delete":
      return `${request.force ? "Force delete" : "Delete"} branch ${request.name}${request.was === null ? "" : ` (was ${request.was.slice(0, 7)})`}`;
    case "set_upstream":
      return request.upstream === null ? `Stop tracking for ${request.name}` : `Track ${request.upstream} from ${request.name}`;
    case "merge":
      return `Merge ${request.source}`;
    case "rebase":
      return `Rebase onto ${request.onto}`;
    case "cherry_pick":
      return `Cherry-pick ${request.oid.slice(0, 7)}`;
    case "revert":
      return `Revert ${request.oid.slice(0, 7)}`;
    case "continue":
      return "Continue operation";
    case "skip":
      return "Skip the current step";
    case "abort":
      return "Abort operation";
  }
}

/** Puts the changes aside and switches. If Git does not switch, the changes come back. */
async function stashAndCheckout(repositoryId: number, name: string, message: string): Promise<StatusSnapshot> {
  await ipc.createStash(repositoryId, message, true);
  try {
    return await ipc.checkoutBranch(repositoryId, name, "keep_changes");
  } catch (error: unknown) {
    const [newest] = await ipc.listStashes(repositoryId);
    if (newest?.message.endsWith(message)) await ipc.applyStash(repositoryId, newest.oid, true);
    throw error;
  }
}

/** Outcome of a branch operation, normalised for display. */
export type BranchOutcome =
  | { kind: "refs"; refs: RefList }
  | { kind: "status"; status: StatusSnapshot }
  | { kind: "integration"; result: IntegrationResult };

/**
 * Branch and integration operations. Results never update caches
 * optimistically: status, refs, history and commit context are refetched
 * (EVENT_CONTRACT.md invalidation rules).
 */
export function useBranchOperation(repositoryId: number): UseMutationResult<BranchOutcome, IpcError, BranchRequest> {
  const client: QueryClient = useQueryClient();
  return useMutation({
    mutationFn: async (request: BranchRequest): Promise<BranchOutcome> => {
      switch (request.kind) {
        case "checkout":
          return { kind: "status", status: await (request.stash === null ? ipc.checkoutBranch(repositoryId, request.name, "keep_changes") : stashAndCheckout(repositoryId, request.name, request.stash)) };
        case "create":
          return { kind: "refs", refs: await ipc.createBranch(repositoryId, request.name, request.startPoint, request.checkout) };
        case "rename":
          return { kind: "refs", refs: await ipc.renameBranch(repositoryId, request.from, request.to) };
        case "delete":
          return { kind: "refs", refs: await ipc.deleteBranch(repositoryId, request.name, request.force) };
        case "set_upstream":
          return { kind: "refs", refs: await ipc.setUpstream(repositoryId, request.name, request.upstream) };
        case "merge":
          return { kind: "integration", result: await ipc.mergeBranch(repositoryId, request.source, "default") };
        case "rebase":
          return { kind: "integration", result: await ipc.rebaseBranch(repositoryId, request.onto) };
        case "cherry_pick":
          return { kind: "integration", result: await ipc.cherryPick(repositoryId, [request.oid]) };
        case "revert":
          return { kind: "integration", result: await ipc.revertCommit(repositoryId, request.oid) };
        case "continue":
          return { kind: "integration", result: await ipc.continueOperation(repositoryId) };
        case "skip":
          return { kind: "integration", result: await ipc.skipOperation(repositoryId) };
        case "abort":
          return { kind: "status", status: await ipc.abortOperation(repositoryId) };
      }
    },
    meta: { operation: "Branch operation", describe: (variables: unknown) => describeBranchRequest(variables as BranchRequest) },
    onSettled: (_data, _error, request) => {
      void client.invalidateQueries({ queryKey: queryKeys.status(repositoryId) });
      void client.invalidateQueries({ queryKey: queryKeys.refs(repositoryId) });
      void reloadLog(client, repositoryId);
      if (request.kind === "checkout" && request.stash !== null) void client.invalidateQueries({ queryKey: queryKeys.stashes(repositoryId) });
      if (request.kind !== "rename" && request.kind !== "delete" && request.kind !== "set_upstream") {
        void client.invalidateQueries({ queryKey: queryKeys.diffs(repositoryId) });
        void client.invalidateQueries({ queryKey: queryKeys.totals(repositoryId) });
      }
      if (
        request.kind !== "rename" &&
        request.kind !== "delete" &&
        !(request.kind === "create" && !request.checkout)
      ) {
        void client.invalidateQueries({ queryKey: queryKeys.commitContext(repositoryId) });
      }
    },
  });
}

export function useConflictVersions(repositoryId: number, path: string | null): UseQueryResult<ConflictVersions, IpcError> {
  return useQuery({
    // The path comes first, as in every diff key, so that a change to the file invalidates this too.
    queryKey: [...queryKeys.diffs(repositoryId), path ?? "", "conflict"],
    queryFn: () => ipc.conflictVersions(repositoryId, path ?? ""),
    enabled: path !== null,
    // The file may be edited outside RustGit at any time.
    staleTime: 0,
  });
}

export interface ConflictResolutionRequest {
  path: string;
  /** `workingId` of the versions the person saw. */
  basedOn: string;
  resolution: ConflictResolution;
}

/**
 * Resolves one conflicted file. The returned status (Git's view after
 * `git add`) replaces the cached one; the UI reads resolution from it, never
 * from its own assumption.
 */
export function useResolveConflict(repositoryId: number): UseMutationResult<StatusSnapshot, IpcError, ConflictResolutionRequest> {
  const client: QueryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ path, basedOn, resolution }: ConflictResolutionRequest) =>
      ipc.resolveConflict(repositoryId, path, basedOn, resolution),
    meta: {
      operation: "Resolve conflict",
      describe: (variables: unknown) => {
        const { path, resolution } = variables as ConflictResolutionRequest;
        return resolution.kind === "ours" || resolution.kind === "theirs" ? `Resolve ${path} with ${resolution.kind}` : `Resolve ${path}`;
      },
    },
    onSuccess: (status: StatusSnapshot) => client.setQueryData(queryKeys.status(repositoryId), status),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.diffs(repositoryId) });
      void client.invalidateQueries({ queryKey: queryKeys.totals(repositoryId) });
      void client.invalidateQueries({ queryKey: queryKeys.commitContext(repositoryId) });
    },
  });
}

/** Opens a conflict again that was resolved during the running merge, rebase, cherry-pick or revert. */
export function useReopenConflict(repositoryId: number): UseMutationResult<StatusSnapshot, IpcError, string> {
  const client: QueryClient = useQueryClient();
  return useMutation({
    mutationFn: (path: string) => ipc.reopenConflict(repositoryId, path),
    meta: { operation: "Reopen conflict", describe: (path: unknown) => `Open the conflict in ${String(path)} again` },
    onSuccess: (status: StatusSnapshot) => client.setQueryData(queryKeys.status(repositoryId), status),
    // It is asked for from a notice as well, when nothing of the conflict is on the screen.
    onError: (error: IpcError, path: string) => notify(`The conflict in ${path} stays resolved. ${error.message}`, { tone: "attention" }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.diffs(repositoryId) });
      void client.invalidateQueries({ queryKey: queryKeys.totals(repositoryId) });
      void client.invalidateQueries({ queryKey: queryKeys.commitContext(repositoryId) });
    },
  });
}

/** Queries for updates from GitHub Releases (stale time: 1 hour). */
export function useUpdateCheck(): UseQueryResult<UpdateCheckResult, IpcError> {
  return useQuery({
    queryKey: queryKeys.updateCheck,
    queryFn: () => ipc.checkForUpdate(),
    staleTime: 60 * 60 * 1000,
    retry: false,
    refetchOnWindowFocus: false,
  });
}
