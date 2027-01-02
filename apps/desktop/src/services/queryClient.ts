import { MutationCache, QueryClient, type InfiniteData } from "@tanstack/react-query";
import type { BranchOutcome } from "./branchQueries";
import { toIpcError, type IpcError } from "./ipc";
import type { FileStatus, LogPage, LogSearch, StatusSnapshot, WorkingDiffSide } from "./types";
import { useActivity } from "../stores/activity";

declare module "@tanstack/react-query" {
  interface Register {
    mutationMeta: {
      /** Human-readable operation name shown in the activity panel. */
      operation: string;
      /** Optional precise label computed from the mutation variables. */
      describe?: (variables: unknown) => string;
      /** Target repository id when variables do not carry one directly. */
      repositoryId?: number | null;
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

export interface LogPageParam {
  skip: number;
  cursor?: string[] | null;
  /** Commits on this page; `LOG_PAGE_SIZE` when it is not given. */
  limit?: number;
}

/** Commits per `log_page` request, and the most that the contract allows. */
export const LOG_PAGE_SIZE = 300;
export const LOG_PAGE_LIMIT = 1800;

/** Context lines for staging diffs; `apply_hunk` must receive the same value. */
export const DIFF_CONTEXT_LINES = 3;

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
  /** Stash list only; immutable stash details/diffs live under `stashContent`. */
  stashes: (repositoryId: number) => ["repositories", repositoryId, "stashes"] as const,
  stashContent: (repositoryId: number, oid: string) => ["repositories", repositoryId, "stash", oid] as const,
  worktrees: (repositoryId: number) => ["repositories", repositoryId, "worktrees"] as const,
  githubLogin: (repositoryId: number, email: string) => ["repositories", repositoryId, "github-login", email] as const,
};

interface PendingStatusRead {
  repositoryId: number;
  paths: readonly string[] | null;
  refreshed: Set<string>;
}

const pendingReads = new WeakMap<QueryClient, Set<PendingStatusRead>>();

/** Read status first and skip diffs already refreshed during this particular watcher event. */
export async function refreshWorktree(
  client: QueryClient,
  repositoryId: number,
  paths: readonly string[] | null,
): Promise<void> {
  const pending = pendingReads.get(client);
  const read: PendingStatusRead = { repositoryId, paths, refreshed: new Set() };
  pending?.add(read);
  try {
    await client.invalidateQueries({ queryKey: queryKeys.status(repositoryId) });
  } finally {
    pending?.delete(read);
  }
  if (paths !== null) {
    refreshPaths(client, repositoryId, paths.filter((path) => !read.refreshed.has(path)));
    return;
  }
  // More files were edited than the watcher could name.
  void client.invalidateQueries({
    queryKey: queryKeys.diffs(repositoryId),
    predicate: ({ queryKey }) => !read.refreshed.has(queryKey[3] as string),
  });
  void client.invalidateQueries({ queryKey: queryKeys.untrackedDirs(repositoryId) });
}

/** Extracts a repository id from mutation metadata or variables when one is present. */
function repositoryIdOf(variables: unknown, metaRepositoryId?: number | null): number | null {
  if (typeof metaRepositoryId === "number") {
    return metaRepositoryId;
  }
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
  client.setQueriesData<InfiniteData<LogPage, LogPageParam>>(
    { queryKey: queryKeys.logAll(repositoryId) },
    (existing) => (existing === undefined ? existing : joinPages(existing)),
  );
  return client.invalidateQueries({ queryKey: queryKeys.logAll(repositoryId) });
}

/**
 * Invalidates repository queries affected by a completed network or history operation.
 * When `workingTree` is true, diffs, totals, stashes and worktrees are invalidated too.
 */
export function invalidateRepositoryState(
  client: QueryClient,
  repositoryId: number,
  { workingTree }: { workingTree: boolean },
): void {
  void client.invalidateQueries({ queryKey: queryKeys.status(repositoryId) });
  void client.invalidateQueries({ queryKey: queryKeys.refs(repositoryId) });
  void reloadLog(client, repositoryId);
  void client.invalidateQueries({ queryKey: queryKeys.commitContext(repositoryId) });
  if (workingTree) {
    void client.invalidateQueries({ queryKey: queryKeys.diffs(repositoryId) });
    void client.invalidateQueries({ queryKey: queryKeys.totals(repositoryId) });
    void client.invalidateQueries({ queryKey: queryKeys.stashes(repositoryId) });
    void client.invalidateQueries({ queryKey: queryKeys.worktrees(repositoryId) });
  }
}

/** Reads the lists of new folders again that one of these files is in. */
function refreshFolders(client: QueryClient, repositoryId: number, paths: readonly string[]): void {
  if (paths.length === 0) return;
  void client.invalidateQueries({
    queryKey: queryKeys.untrackedDirs(repositoryId),
    predicate: ({ queryKey }) => {
      const rawDir: unknown = queryKey[3];
      if (typeof rawDir !== "string") return false;
      const dir: string = rawDir.replace(/\/+$/, "");
      if (dir === "") return true;
      const prefix = `${dir}/`;
      return paths.some((path) => path === dir || path.startsWith(prefix));
    },
  });
}

/** Reads again what is open of files that were edited. */
export function refreshPaths(client: QueryClient, repositoryId: number, paths: readonly string[]): void {
  if (paths.length === 0) return;
  const edited: ReadonlySet<string> = new Set(paths);
  void client.invalidateQueries({
    queryKey: queryKeys.diffs(repositoryId),
    predicate: ({ queryKey }) => edited.has(queryKey[3] as string),
  });
  refreshFolders(client, repositoryId, paths);
}

/** What Git says about a file. As long as that stays the same and nobody edits the file, so do its diffs. */
function sameStatus(previous: FileStatus | undefined, file: FileStatus): boolean {
  if (previous === file) return true;
  return (
    previous !== undefined &&
    previous.staged === file.staged &&
    previous.unstaged === file.unstaged &&
    previous.conflicted === file.conflicted &&
    previous.originalPath === file.originalPath &&
    previous.untrackedCount === file.untrackedCount &&
    previous.indexId === file.indexId
  );
}

/** The files that Git says something else about now, with what it says; null when they are not changed any more. */
function changedFiles(before: StatusSnapshot, after: StatusSnapshot): Map<string, FileStatus | null> {
  const known = new Map<string, FileStatus>();
  for (const file of before.files) known.set(file.path, file);
  const changed: Map<string, FileStatus | null> = new Map();
  for (const file of after.files) {
    // What is staged is compared with the last commit.
    const otherBase: boolean = file.staged !== null && before.branch.oid !== after.branch.oid;
    if (otherBase || !sameStatus(known.get(file.path), file)) changed.set(file.path, file);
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
  const pending = new Set<PendingStatusRead>();
  pendingReads.set(client, pending);
  client.getQueryCache().subscribe((event) => {
    const { queryKey, queryHash, state } = event.query;
    if (queryKey[0] !== "repositories" || queryKey[2] !== "status") return;
    const repositoryId = queryKey[1] as number;
    if (event.type === "removed") {
      last.delete(queryHash);
      for (const read of pending) if (read.repositoryId === repositoryId) read.refreshed.clear();
      return;
    }
    if (event.type !== "updated" || event.action.type !== "success") return;
    const before: StatusSnapshot | undefined = last.get(queryHash);
    const after = state.data as StatusSnapshot;
    last.set(queryHash, after);
    if (before === undefined || (before.files === after.files && before.branch.oid === after.branch.oid)) return;
    const changed = changedFiles(before, after);
    if (changed.size === 0) return;

    // Overlapping reads each need only the paths changed since they started.
    for (const read of pending) {
      if (read.repositoryId !== repositoryId) continue;
      if (read.paths === null) {
        for (const path of changed.keys()) read.refreshed.add(path);
      } else {
        for (const path of read.paths) if (changed.has(path)) read.refreshed.add(path);
      }
    }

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

export function createQueryClient(): QueryClient {
  // Assigned below; callbacks only run after construction.
  let client: QueryClient | null = null;
  // Every labelled mutation is an operation the user started; record its real outcome.
  const mutationCache: MutationCache = new MutationCache({
    onMutate: (variables, mutation) => {
      const label: string | undefined = mutation.meta?.describe?.(variables) ?? mutation.meta?.operation;
      if (label !== undefined) {
        useActivity.getState().started(mutation.mutationId, label, repositoryIdOf(variables, mutation.meta?.repositoryId));
      }
    },
    onSettled: (data, error, _variables, _context, mutation) => {
      if (mutation.meta?.operation !== undefined) {
        const failure: IpcError | null = error === null ? null : toIpcError(error);
        useActivity
          .getState()
          .finished(
            mutation.mutationId,
            failure === null ? null : { kind: failure.kind, message: failure.message },
            Date.now(),
            openQuestion(data),
          );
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
      // Operations retain full status snapshots. Activity has its own history, and TanStack
      // keeps pending mutations and results still observed by the UI regardless of gcTime.
      mutations: { retry: false, networkMode: "always", gcTime: 10_000 },
    },
  });
  followStatus(client);
  return client;
}
