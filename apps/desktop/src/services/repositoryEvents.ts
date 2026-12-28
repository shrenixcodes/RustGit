import { useEffect } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ipc } from "./ipc";
import { queryKeys, refreshPaths, reloadLog } from "./queries";
import type { ChangeScope, RepositoryChangedEvent } from "./types";

/**
 * Maps a `repository-changed` event to the cached queries it makes stale (EVENT_CONTRACT.md).
 * What was staged or committed is not named here: the diffs follow the status, see `followStatus`.
 */
export function invalidateForChange(client: QueryClient, event: RepositoryChangedEvent): void {
  const id: number = event.repositoryId;
  const scopes: ReadonlySet<string> = new Set(event.scopes);
  // Also after a push or fetch in a terminal: how far the branch is ahead or behind is part of it.
  const read: Promise<void> = client.invalidateQueries({ queryKey: queryKeys.status(id) });
  if (scopes.has("worktree") || scopes.has("index") || scopes.has("head")) {
    void client.invalidateQueries({ queryKey: queryKeys.totals(id) });
  }
  if (scopes.has("worktree")) {
    // The status first, so that no diff is asked for of a file that is not changed any more.
    void read.then(() => {
      if (event.worktreePaths != null) return refreshPaths(client, id, event.worktreePaths);
      // More files were edited than the event can name.
      void client.invalidateQueries({ queryKey: queryKeys.diffs(id) });
      void client.invalidateQueries({ queryKey: queryKeys.untrackedDirs(id) });
    });
  }
  // It says who commits, and whether the last commit is on the remote already.
  if (scopes.has("head") || scopes.has("refs") || scopes.has("config")) {
    void client.invalidateQueries({ queryKey: queryKeys.commitContext(id) });
  }
  if (scopes.has("refs") || scopes.has("head")) {
    void client.invalidateQueries({ queryKey: queryKeys.refs(id) });
    void reloadLog(client, id);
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
