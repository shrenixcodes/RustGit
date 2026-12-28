import { useEffect } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ipc, toIpcError, type IpcError } from "./ipc";
import { queryKeys, reloadLog } from "./queries";
import { tellResult } from "./results";
import type { OperationFinishedEvent, OperationKind, OperationProgressEvent, OperationStarted, PullMode } from "./types";
import { useActivity } from "../stores/activity";
import { notify } from "../stores/notices";
import { useOperations } from "../stores/operations";

/**
 * Long-running Git operations. A `start_*` command returns an id at once;
 * progress and the single finish come from backend events. The activity
 * log records the operation until its finish event, not until `start_*`
 * returned, so "done" there means that Git finished.
 */

/** Activity record ids for network operations, apart from mutation ids. */
const ACTIVITY_ID_BASE = 1_000_000_000;
let nextActivityId: number = ACTIVITY_ID_BASE;

/** Operations that were started here and have not finished. */
const underWay: Map<string, { activityId: number; options: StartOptions }> = new Map();
/** A finish that arrived before `start_*` resolved (events can overtake the reply). */
const earlyFinishes: Map<string, OperationFinishedEvent> = new Map();
const waiters: Map<string, Array<(event: OperationFinishedEvent) => void>> = new Map();
/** How recent operations ended, for those who ask only afterwards. */
const results: Map<string, OperationFinishedEvent> = new Map();
const KEPT_RESULTS = 20;
/** Set while the app listens for events. */
let cache: QueryClient | null = null;

export interface StartOptions {
  kind: OperationKind;
  label: string;
  repositoryId: number | null;
  start: () => Promise<OperationStarted>;
  /** Started by RustGit rather than the user: nothing is said about it. */
  background?: boolean;
  /** What to say when it worked. Without it, whoever started the operation tells the result. */
  done?: string;
  /** For a pull that is the first half of a sync. */
  thenPush?: boolean;
}

/** What the user has started in this repository and what has not finished; also while it is still starting. */
function busyWith(repositoryId: number): string | null {
  const running = useActivity.getState().operations.find((record) => record.id >= ACTIVITY_ID_BASE && record.outcome === "running" && !record.background && record.repositoryId === repositoryId);
  return running?.label ?? null;
}

/** Starts an operation and registers it; rejects with the start error (also logged and told). */
export async function startOperation(options: StartOptions): Promise<string> {
  const { kind, label, repositoryId, start, background = false } = options;
  const other: string | null = background || repositoryId === null ? null : busyWith(repositoryId);
  if (other !== null) {
    // The same once more comes from a double click or a held key: it is under way, so there is nothing to say.
    if (other !== label && options.done !== undefined) notify(`${label} did not start: “${other}” is still running.`, { tone: "attention" });
    throw toIpcError({ kind: "operation_in_progress", message: `“${other}” is still running.` });
  }
  const activityId: number = nextActivityId++;
  useActivity.getState().started(activityId, label, repositoryId, Date.now(), background);
  let started: OperationStarted;
  try {
    started = await start();
  } catch (error: unknown) {
    const failure: IpcError = toIpcError(error);
    useActivity.getState().finished(activityId, { kind: failure.kind, message: failure.message });
    if (options.done !== undefined && !background) notify(`${label} did not start: ${failure.message}`, { tone: "attention" });
    throw failure;
  }
  underWay.set(started.operationId, { activityId, options });
  if (repositoryId !== null && (kind === "fetch" || kind === "pull")) {
    lastFetchedAt.set(repositoryId, Date.now());
  }
  useOperations.getState().started({ operationId: started.operationId, kind, label, repositoryId, background });
  const early: OperationFinishedEvent | undefined = earlyFinishes.get(started.operationId);
  if (early !== undefined) {
    earlyFinishes.delete(started.operationId);
    finish(early, cache);
  }
  return started.operationId;
}

/** Resolves when the operation's finish event arrives, or at once when it has. */
export function whenFinished(operationId: string): Promise<OperationFinishedEvent> {
  const known: OperationFinishedEvent | undefined = results.get(operationId);
  if (known !== undefined) return Promise.resolve(known);
  return new Promise((resolve) => {
    const list = waiters.get(operationId) ?? [];
    list.push(resolve);
    waiters.set(operationId, list);
  });
}

/** Asks the backend to cancel; `false` means it can no longer be cancelled. */
export async function cancelOperation(operationId: string): Promise<boolean> {
  const cancelled: boolean = await ipc.cancelOperation(operationId);
  if (!cancelled) useOperations.getState().notCancellable(operationId);
  return cancelled;
}

function finish(event: OperationFinishedEvent, client: QueryClient | null): void {
  const started = underWay.get(event.operationId);
  if (started === undefined) {
    earlyFinishes.set(event.operationId, event);
    return;
  }
  const { activityId, options } = started;
  underWay.delete(event.operationId);
  results.set(event.operationId, event);
  if (results.size > KEPT_RESULTS) results.delete(results.keys().next().value as string);
  const known = useOperations.getState().operations[event.operationId];
  useOperations.getState().finished(event.operationId, event.outcome, event.error);
  const error =
    event.outcome === "succeeded"
      ? null
      : event.error !== null
        ? { kind: event.error.kind, message: event.error.message }
        : { kind: "operation_cancelled" as const, message: "Cancelled." };
  useActivity.getState().finished(activityId, error);

  if (client !== null) {
    void client.invalidateQueries({ queryKey: queryKeys.commandHistory });
    const repositoryId: number | null = known?.repositoryId ?? event.repositoryId;
    if (known?.kind === "clone") {
      void client.invalidateQueries({ queryKey: queryKeys.repositories, exact: true });
    } else if (repositoryId !== null) {
      if (known?.kind === "fetch") {
        if (event.unchanged !== true) {
          void client.invalidateQueries({ queryKey: queryKeys.status(repositoryId) });
          void client.invalidateQueries({ queryKey: queryKeys.refs(repositoryId) });
          void reloadLog(client, repositoryId);
          void client.invalidateQueries({ queryKey: queryKeys.commitContext(repositoryId) });
        }
      } else if (known?.kind === "push" || known?.kind === "delete_remote_branch") {
        void client.invalidateQueries({ queryKey: queryKeys.status(repositoryId) });
        void client.invalidateQueries({ queryKey: queryKeys.refs(repositoryId) });
        void reloadLog(client, repositoryId);
        void client.invalidateQueries({ queryKey: queryKeys.commitContext(repositoryId) });
      } else {
        // Pull (or unknown): remote refs, branch head, and working tree may all change.
        void client.invalidateQueries({ queryKey: queryKeys.status(repositoryId) });
        void client.invalidateQueries({ queryKey: queryKeys.refs(repositoryId) });
        void reloadLog(client, repositoryId);
        void client.invalidateQueries({ queryKey: queryKeys.diffs(repositoryId) });
        void client.invalidateQueries({ queryKey: queryKeys.totals(repositoryId) });
        void client.invalidateQueries({ queryKey: queryKeys.commitContext(repositoryId) });
        void client.invalidateQueries({ queryKey: queryKeys.stashes(repositoryId) });
        void client.invalidateQueries({ queryKey: queryKeys.worktrees(repositoryId) });
      }
    }
  }
  tellResult(options, event);
  const list = waiters.get(event.operationId);
  waiters.delete(event.operationId);
  list?.forEach((resolve) => resolve(event));
}

/** Test hook: route an event as the listener would. */
export function handleFinished(event: OperationFinishedEvent, client: QueryClient | null): void {
  finish(event, client);
}

export function handleProgress(event: OperationProgressEvent): void {
  useOperations.getState().progressed(event.operationId, event.phase, event.progress);
  // Pull cannot be cancelled after its fetch phase; the backend says so on
  // request, but the phase text is Git's own, so cancellation is attempted and
  // the reply decides (see cancelOperation).
}

/** Mounted once: routes operation events to the store, the activity log and the cache. */
export function useOperationEvents(): void {
  const client: QueryClient = useQueryClient();
  useEffect(() => {
    let disposed = false;
    cache = client;
    const stops: UnlistenFn[] = [];
    const keep = (stop: UnlistenFn): void => {
      if (disposed) stop();
      else stops.push(stop);
    };
    void listen<OperationProgressEvent>("operation-progress", (event) => handleProgress(event.payload))
      .then(keep)
      .catch(() => {});
    void listen<OperationFinishedEvent>("operation-finished", (event) => finish(event.payload, client))
      .then(keep)
      .catch(() => {});
    return () => {
      disposed = true;
      cache = null;
      stops.forEach((stop) => stop());
    };
  }, [client]);
}

export const PULL_LABEL: Record<PullMode, string> = {
  ff_only: "Pull",
  merge: "Pull and merge",
  rebase: "Pull and rebase",
};

/** Operation starters for one repository; each resolves with the operation id. */
export function networkActions(repositoryId: number) {
  return {
    fetch: (remote: string | null, prune = true, background = false): Promise<string> =>
      startOperation({
        kind: "fetch",
        label: background ? "Fetch all remotes (automatic)" : remote === null ? "Fetch all remotes" : `Fetch ${remote}`,
        repositoryId,
        background,
        done: "Fetched.",
        start: () => ipc.startFetch(repositoryId, remote, prune, background),
      }),
    pull: (mode: PullMode, thenPush = false): Promise<string> =>
      startOperation({ kind: "pull", label: PULL_LABEL[mode], repositoryId, done: "Pulled.", thenPush, start: () => ipc.startPull(repositoryId, mode) }),
    push: (args: { remote?: string | null; branch?: string | null; setUpstream: boolean; forceWithLease: boolean }): Promise<string> =>
      startOperation({
        kind: "push",
        label: args.forceWithLease
          ? `Force push ${args.branch ?? "current branch"}`
          : args.setUpstream
            ? `Publish ${args.branch ?? "current branch"}${args.remote ? ` to ${args.remote}` : ""}`
            : `Push ${args.branch ?? "current branch"}`,
        repositoryId,
        done: args.setUpstream ? `Published${args.branch == null ? "" : ` ${args.branch}`}${args.remote ? ` to ${args.remote}` : ""}.` : `Pushed${args.branch == null ? "" : ` ${args.branch}`}.`,
        start: () => ipc.startPush({ id: repositoryId, ...args }),
      }),
    deleteRemoteBranch: (remote: string, branch: string): Promise<string> =>
      startOperation({
        kind: "delete_remote_branch",
        label: `Delete ${remote}/${branch}`,
        repositoryId,
        done: `Deleted ${branch} on ${remote}.`,
        start: () => ipc.startDeleteRemoteBranch(repositoryId, remote, branch),
      }),
  };
}

/** Pull, then push what is left. Stops when the pull does not get through. */
export async function sync(repositoryId: number, mode: PullMode): Promise<void> {
  const actions = networkActions(repositoryId);
  const pulled: OperationFinishedEvent = await whenFinished(await actions.pull(mode, true));
  if (pulled.outcome === "succeeded") await actions.push({ setUpstream: false, forceWithLease: false });
}

/** Auto-fetch interval: 5 minutes. */
export const AUTO_FETCH_INTERVAL_MS = 5 * 60 * 1000;
/** Short delay before the first background fetch after opening a repository. */
export const AUTO_FETCH_INITIAL_DELAY_MS = 2_000;
/** Minimum time between automatic fetches for the same repository. */
export const AUTO_FETCH_MIN_GAP_MS = 60_000;

const lastFetchedAt: Map<number, number> = new Map();

/** Test hook: clears recorded per-repository fetch timestamps. */
export function resetAutoFetchState(): void {
  lastFetchedAt.clear();
}

/**
 * Periodically fetches remotes in the background for the active repository,
 * matching GitHub Desktop parity. Also fetches shortly after opening a
 * repository and when the window returns to focus, throttled by a minimum gap.
 * Only runs when:
 * 1. An active repository is selected.
 * 2. Window is visible (document.visibilityState === "visible").
 * 3. Browser is online (navigator.onLine).
 * 4. No other sync operation is currently active.
 */
export function useAutoFetch(repositoryId: number | null, enabled: boolean = true): void {
  useEffect(() => {
    if (repositoryId === null || !enabled) return;

    const maybeFetch = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      if (typeof navigator !== "undefined" && !navigator.onLine) return;

      const last: number | undefined = lastFetchedAt.get(repositoryId);
      if (last !== undefined && Date.now() - last < AUTO_FETCH_MIN_GAP_MS) return;

      const operations = useOperations.getState().operations;
      const isBusy = Object.values(operations).some(
        (op) =>
          op.repositoryId === repositoryId &&
          op.outcome === "running" &&
          (op.kind === "fetch" || op.kind === "pull" || op.kind === "push"),
      );
      if (isBusy) return;

      lastFetchedAt.set(repositoryId, Date.now());
      // Background: no credential prompts, and a failure (offline, signed out)
      // is logged in Activity without raising the failure badge.
      networkActions(repositoryId)
        .fetch(null, true, true)
        .catch(() => {});
    };

    const initialTimer = window.setTimeout(maybeFetch, AUTO_FETCH_INITIAL_DELAY_MS);
    const interval = window.setInterval(maybeFetch, AUTO_FETCH_INTERVAL_MS);
    const onFocusOrVisible = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      maybeFetch();
    };
    window.addEventListener("focus", onFocusOrVisible);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onFocusOrVisible);
    }

    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocusOrVisible);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onFocusOrVisible);
      }
    };
  }, [repositoryId, enabled]);
}
