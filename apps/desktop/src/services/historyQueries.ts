import { useEffect } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
  type UseInfiniteQueryResult,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import { ipc, type IpcError } from "./ipc";
import { forgetRepositoryNetworkState } from "./network";
import {
  LOG_PAGE_LIMIT,
  LOG_PAGE_SIZE,
  queryKeys,
  type LogFilters,
  type LogPageParam,
} from "./queryClient";
import type {
  CommandRecord,
  CommitDetails,
  FileDiff,
  GitInfo,
  LogPage,
  RefList,
  RepositoryEntry,
  Settings,
  StatusSnapshot,
  ThemePreference,
  UpdateCheckResult,
} from "./types";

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
  onRemoved?: (variables: TVariables) => void,
): UseMutationResult<TResult, IpcError, TVariables> {
  const client: QueryClient = useQueryClient();
  return useMutation({
    mutationFn,
    meta: { operation },
    onSuccess: (_data, variables) => {
      onRemoved?.(variables);
      return client.invalidateQueries({ queryKey: queryKeys.repositories, exact: true });
    },
  });
}

export const useAddRepository = () => useRepositoryListMutation("Add repository", ipc.addRepository);
export const useInitRepository = () => useRepositoryListMutation("Create repository", ipc.initRepository);
export const useOpenRepository = () => useRepositoryListMutation("Open repository", ipc.openRepository);
export const useRemoveRepository = () =>
  useRepositoryListMutation("Remove repository from list", ipc.removeRepository, (id: number) => {
    forgetRepositoryNetworkState(id);
  });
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
      () =>
        void client.prefetchQuery({
          queryKey: queryKeys.commit(repositoryId, oid),
          queryFn: () => ipc.commitDetails(repositoryId, oid),
          staleTime: Infinity,
        }),
      120,
    );
    return () => window.clearTimeout(timer);
  }, [client, repositoryId, oid]);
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
