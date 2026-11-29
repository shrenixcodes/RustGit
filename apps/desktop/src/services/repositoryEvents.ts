import { useEffect } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ipc } from "./ipc";
import { invalidateDiffsForPaths, queryKeys, resetLogToFirstPage } from "./queries";
import type { ChangeScope, FileStatus, RepositoryChangedEvent, StatusSnapshot } from "./types";

function fileSignature(file: FileStatus): string {
  return `${file.staged ?? ""}|${file.unstaged ?? ""}|${file.conflicted ? 1 : 0}|${file.originalPath ?? ""}|${file.untrackedCount ?? ""}`;
}

function diffStatusPaths(before: readonly FileStatus[], after: readonly FileStatus[]): Set<string> {
  const prevMap: Map<string, string> = new Map(before.map((file) => [file.path, fileSignature(file)]));
  const nextMap: Map<string, string> = new Map(after.map((file) => [file.path, fileSignature(file)]));
  const changed: Set<string> = new Set();
  for (const [path, sig] of prevMap) {
    if (nextMap.get(path) !== sig) changed.add(path);
  }
  for (const [path, sig] of nextMap) {
    if (prevMap.get(path) !== sig) changed.add(path);
  }
  return changed;
}

/** Maps a `repository-changed` event to the cached queries it makes stale (EVENT_CONTRACT.md). */
export function invalidateForChange(client: QueryClient, event: RepositoryChangedEvent): void {
  const id: number = event.repositoryId;
  const scopes: ReadonlySet<string> = new Set(event.scopes);
  if (scopes.has("worktree") || scopes.has("index") || scopes.has("head")) {
    const prevStatus: StatusSnapshot | undefined = client.getQueryData<StatusSnapshot>(queryKeys.status(id));
    if (scopes.has("head") || prevStatus === undefined) {
      void client.invalidateQueries({ queryKey: queryKeys.status(id) });
      void client.invalidateQueries({ queryKey: queryKeys.diffs(id) });
      if (client.getQueriesData({ queryKey: queryKeys.untrackedDirs(id) }).length > 0) {
        void client.invalidateQueries({ queryKey: queryKeys.untrackedDirs(id) });
      }
    } else {
      const worktreePaths: string[] | null | undefined = event.worktreePaths;
      void client.invalidateQueries({ queryKey: queryKeys.status(id) }).then(() => {
        if (worktreePaths === null) {
          void client.invalidateQueries({ queryKey: queryKeys.diffs(id) });
          void client.invalidateQueries({ queryKey: queryKeys.untrackedDirs(id) });
          return;
        }
        const nextStatus: StatusSnapshot | undefined = client.getQueryData<StatusSnapshot>(queryKeys.status(id));
        if (nextStatus === undefined) {
          void client.invalidateQueries({ queryKey: queryKeys.diffs(id) });
          return;
        }
        const changed: Set<string> = diffStatusPaths(prevStatus.files, nextStatus.files);
        if (worktreePaths !== undefined) {
          for (const path of worktreePaths) changed.add(path);
        }
        invalidateDiffsForPaths(client, id, changed);
        if (changed.size > 0) {
          void client.invalidateQueries({
            queryKey: queryKeys.untrackedDirs(id),
            predicate: (query) => {
              const dir: unknown = query.queryKey[3];
              if (typeof dir !== "string") return false;
              const prefix: string = dir.endsWith("/") ? dir : `${dir}/`;
              for (const path of changed) {
                if (path === dir || path.startsWith(prefix)) return true;
              }
              return false;
            },
          });
        }
      });
    }
    void client.invalidateQueries({ queryKey: queryKeys.totals(id) });
  }
  if (scopes.has("head") || scopes.has("config")) {
    void client.invalidateQueries({ queryKey: queryKeys.commitContext(id) });
  }
  if (scopes.has("refs") || scopes.has("head")) {
    void client.invalidateQueries({ queryKey: queryKeys.refs(id) });
    resetLogToFirstPage(client, id);
    // refs/stash is a ref; worktrees show their branch and HEAD.
    void client.invalidateQueries({ queryKey: queryKeys.stashes(id) });
    void client.invalidateQueries({ queryKey: queryKeys.worktrees(id) });
  }
  if (scopes.has("config")) {
    void client.invalidateQueries({ queryKey: queryKeys.refs(id) });
    void client.invalidateQueries({ queryKey: queryKeys.remotes(id) });
  }
}

interface PendingRepositoryChange {
  scopes: Set<ChangeScope>;
  worktreePaths: Set<string> | null;
}

const MAX_COALESCED_PATHS = 100;

/**
 * Watches the open repository for filesystem changes while it is open, so
 * status, refs and history follow edits made outside RustGit. While the
 * window is hidden, changes are accumulated and flushed once when visible
 * again.
 */
export function useRepositoryWatcher(repositoryId: number | null): void {
  const client: QueryClient = useQueryClient();

  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | null = null;
    const pending: Map<number, PendingRepositoryChange> = new Map();

    const recordWhileHidden = (event: RepositoryChangedEvent): void => {
      let entry: PendingRepositoryChange | undefined = pending.get(event.repositoryId);
      if (entry === undefined) {
        entry = { scopes: new Set(), worktreePaths: new Set() };
        pending.set(event.repositoryId, entry);
      }
      for (const scope of event.scopes) entry.scopes.add(scope);
      if (event.worktreePaths == null) {
        if (event.scopes.includes("worktree")) entry.worktreePaths = null;
      } else if (entry.worktreePaths !== null) {
        for (const path of event.worktreePaths) {
          if (entry.worktreePaths.size >= MAX_COALESCED_PATHS) {
            entry.worktreePaths = null;
            break;
          }
          entry.worktreePaths.add(path);
        }
      }
    };

    const flushPending = (): void => {
      if (pending.size === 0) return;
      const entries = [...pending.entries()];
      pending.clear();
      for (const [id, entry] of entries) {
        invalidateForChange(client, {
          repositoryId: id,
          scopes: [...entry.scopes],
          worktreePaths: entry.worktreePaths === null ? null : [...entry.worktreePaths],
        });
      }
    };

    const onVisibilityChange = (): void => {
      if (typeof document !== "undefined" && !document.hidden) {
        flushPending();
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }

    void listen<RepositoryChangedEvent>("repository-changed", (event) => {
      if (typeof document !== "undefined" && document.hidden) {
        recordWhileHidden(event.payload);
      } else {
        invalidateForChange(client, event.payload);
      }
    })
      .then((stop: UnlistenFn) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => {
        // Events unavailable (e.g. outside Tauri); focus refresh not needed when watcher fails.
      });

    if (repositoryId !== null) {
      ipc.watchRepository(repositoryId).catch(() => {
        // Recorded by the backend command history; not fatal for the UI.
      });
    }

    return () => {
      disposed = true;
      unlisten?.();
      pending.clear();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      if (repositoryId !== null) {
        ipc.unwatchRepository(repositoryId).catch(() => {});
      }
    };
  }, [client, repositoryId]);
}
