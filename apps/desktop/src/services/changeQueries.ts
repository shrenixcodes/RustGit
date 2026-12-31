import { useRef } from "react";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import { ipc, type IpcError } from "./ipc";
import { DIFF_CONTEXT_LINES, queryKeys, refreshPaths, reloadLog } from "./queryClient";
import type {
  ChangeTotals,
  CommitContext,
  CommitResult,
  ConflictResolution,
  ConflictVersions,
  FileDiff,
  HunkAction,
  StatusSnapshot,
  WorkingDiffSide,
} from "./types";
import { EMPTY_DRAFT, type CommitDraft } from "../stores/drafts";
import { notify } from "../stores/notices";
import { useUi } from "../stores/ui";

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
    meta: { operation: "Save Git identity", repositoryId },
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
function describeStaging(request: StagingRequest): string {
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
    meta: {
      operation: "Change staging",
      repositoryId,
      describe: (variables: unknown) => describeStaging(variables as StagingRequest),
    },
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
  // Tracks status update count when each commit starts so we never clobber a newer status snapshot.
  const statusUpdateCounts = useRef<WeakMap<CommitRequest, number>>(new WeakMap());
  return useMutation({
    mutationKey: queryKeys.commitMutation(repositoryId),
    mutationFn: (request: CommitRequest) => {
      const before = client.getQueryState(queryKeys.status(repositoryId))?.dataUpdateCount ?? 0;
      statusUpdateCounts.current.set(request, before);
      return ipc.createCommit(repositoryId, request.message, request.amend);
    },
    meta: {
      operation: "Commit",
      repositoryId,
      describe: (variables: unknown) => ((variables as CommitRequest).amend ? "Amend commit" : "Commit"),
    },
    onSuccess: async (result: CommitResult, request: CommitRequest) => {
      const { sent } = request;
      const statusKey = queryKeys.status(repositoryId);
      const beforeCount = statusUpdateCounts.current.get(request);
      statusUpdateCounts.current.delete(request);
      const currentCount = client.getQueryState(statusKey)?.dataUpdateCount ?? 0;

      // Here and not where the button is: hooks take time, and meanwhile another repository may be open or the next message begun.
      // Leave absent drafts alone so a removed repository's saved localStorage draft is not erased.
      const { commitDrafts, setCommitDraft } = useUi.getState();
      const now: CommitDraft | undefined = commitDrafts[repositoryId];
      if (now !== undefined) {
        if (now.summary === sent.summary && now.description === sent.description) setCommitDraft(repositoryId, EMPTY_DRAFT);
        else if (now.amend !== null) setCommitDraft(repositoryId, { ...now, amend: null, before: null });
      }

      // Apply returned status before awaiting log reload so UI updates promptly without clobbering newer updates.
      if (beforeCount === undefined || currentCount === beforeCount) {
        client.setQueryData(statusKey, result.status);
      } else {
        void client.invalidateQueries({ queryKey: statusKey });
      }
      void client.invalidateQueries({ queryKey: queryKeys.refs(repositoryId) });
      await reloadLog(client, repositoryId);
    },
    onSettled: (_data, error, request) => {
      statusUpdateCounts.current.delete(request);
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

interface ConflictResolutionRequest {
  path: string;
  /** `workingId` of the versions the person saw. */
  basedOn: string;
  resolution: ConflictResolution;
}

/** Invalidates conflict-related caches; reloads status as well after errors such as `stale_diff`. */
function invalidateConflictState(client: QueryClient, repositoryId: number, error: IpcError | null): void {
  if (error !== null) {
    void client.invalidateQueries({ queryKey: queryKeys.status(repositoryId) });
  }
  void client.invalidateQueries({ queryKey: queryKeys.diffs(repositoryId) });
  void client.invalidateQueries({ queryKey: queryKeys.totals(repositoryId) });
  void client.invalidateQueries({ queryKey: queryKeys.commitContext(repositoryId) });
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
      repositoryId,
      describe: (variables: unknown) => {
        const { path, resolution } = variables as ConflictResolutionRequest;
        return resolution.kind === "ours" || resolution.kind === "theirs"
          ? `Resolve ${path} with ${resolution.kind}`
          : `Resolve ${path}`;
      },
    },
    onSuccess: (status: StatusSnapshot) => client.setQueryData(queryKeys.status(repositoryId), status),
    onSettled: (_data, error) => invalidateConflictState(client, repositoryId, error),
  });
}

/** Opens a conflict again that was resolved during the running merge, rebase, cherry-pick or revert. */
export function useReopenConflict(repositoryId: number): UseMutationResult<StatusSnapshot, IpcError, string> {
  const client: QueryClient = useQueryClient();
  return useMutation({
    mutationFn: (path: string) => ipc.reopenConflict(repositoryId, path),
    meta: {
      operation: "Reopen conflict",
      repositoryId,
      describe: (path: unknown) => `Open the conflict in ${String(path)} again`,
    },
    onSuccess: (status: StatusSnapshot) => client.setQueryData(queryKeys.status(repositoryId), status),
    // It is asked for from a notice as well, when nothing of the conflict is on the screen.
    onError: (error: IpcError, path: string) =>
      notify(`The conflict in ${path} stays resolved. ${error.message}`, { tone: "attention" }),
    onSettled: (_data, error) => invalidateConflictState(client, repositoryId, error),
  });
}
