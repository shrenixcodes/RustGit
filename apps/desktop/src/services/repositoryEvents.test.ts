import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { invalidateForChange, useRepositoryWatcher } from "./repositoryEvents";
import { createQueryClient, queryKeys } from "./queries";
import type { StatusSnapshot } from "./types";

const listeners: Map<string, (event: { payload: unknown }) => void> = new Map();

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((eventName: string, handler: (event: { payload: unknown }) => void) => {
    listeners.set(eventName, handler);
    return Promise.resolve(() => {
      listeners.delete(eventName);
    });
  }),
}));

vi.mock("./ipc", () => ({
  ipc: {
    watchRepository: vi.fn().mockResolvedValue(undefined),
    unwatchRepository: vi.fn().mockResolvedValue(undefined),
    repositoryStatus: vi.fn(),
  },
  toIpcError: vi.fn((e: unknown) => ({ kind: "internal", message: String(e) })),
}));

async function invalidatedKeys(scopes: Parameters<typeof invalidateForChange>[1]["scopes"]): Promise<unknown[]> {
  const client: QueryClient = new QueryClient();
  const spy = vi.spyOn(client, "invalidateQueries").mockResolvedValue();
  invalidateForChange(client, { repositoryId: 4, scopes, worktreePaths: null });
  await Promise.resolve();
  return spy.mock.calls.map((call) => (call[0] as { queryKey: unknown }).queryKey);
}

describe("invalidateForChange", () => {
  it("refreshes every diff when more files were edited than can be named", async () => {
    expect(await invalidatedKeys(["worktree"])).toEqual([
      ["repositories", 4, "status"],
      ["repositories", 4, "totals"],
      ["repositories", 4, "diff"],
      ["repositories", 4, "untracked-dir"],
    ]);
  });

  it("leaves the diffs to the status when files were only staged", async () => {
    expect(await invalidatedKeys(["index"])).toEqual([
      ["repositories", 4, "status"],
      ["repositories", 4, "totals"],
    ]);
  });

  it("refreshes refs, history and what the top bar says for reference changes", async () => {
    expect(await invalidatedKeys(["refs"])).toEqual([
      ["repositories", 4, "status"],
      ["repositories", 4, "commit-context"],
      ["repositories", 4, "refs"],
      ["repositories", 4, "log"],
      ["repositories", 4, "stashes"],
      ["repositories", 4, "worktrees"],
    ]);
  });

  it("refreshes everything affected when HEAD moves", async () => {
    expect(await invalidatedKeys(["head"])).toEqual([
      ["repositories", 4, "status"],
      ["repositories", 4, "totals"],
      ["repositories", 4, "commit-context"],
      ["repositories", 4, "refs"],
      ["repositories", 4, "log"],
      ["repositories", 4, "stashes"],
      ["repositories", 4, "worktrees"],
    ]);
  });

  it("reads the status once when files and references change together", async () => {
    expect((await invalidatedKeys(["index", "refs"])).filter((key) => JSON.stringify(key) === JSON.stringify(["repositories", 4, "status"]))).toHaveLength(1);
  });

  it("refreshes commit identity, refs and remotes for config changes", async () => {
    expect(await invalidatedKeys(["config"])).toEqual([
      ["repositories", 4, "status"],
      ["repositories", 4, "commit-context"],
      ["repositories", 4, "refs"],
      ["repositories", 4, "remotes"],
    ]);
  });

  it("refreshes commit context and refs once when HEAD and config change together", async () => {
    const keys = await invalidatedKeys(["head", "config"]);
    for (const key of [queryKeys.commitContext(4), queryKeys.refs(4)]) {
      expect(keys.filter((candidate) => JSON.stringify(candidate) === JSON.stringify(key))).toHaveLength(1);
    }
  });

  it("drops extra log pages before invalidating history when refs move", () => {
    const client: QueryClient = new QueryClient();
    const logKey = queryKeys.log(4, { revision: null, search: null, since: null, until: null });
    client.setQueryData(logKey, {
      pages: [
        { commits: [], hasMore: true, nextCursor: ["abc"] },
        { commits: [], hasMore: false },
      ],
      pageParams: [{ skip: 0, cursor: null }, { skip: 300, cursor: ["abc"] }],
    });
    vi.spyOn(client, "invalidateQueries").mockResolvedValue();
    invalidateForChange(client, { repositoryId: 4, scopes: ["refs"] });
    const updated = client.getQueryData<{ pages: unknown[]; pageParams: unknown[] }>(logKey);
    expect(updated?.pages).toHaveLength(1);
    expect(updated?.pageParams).toHaveLength(1);
  });

  it("reads only the files again that were edited, and the status before them", async () => {
    const client: QueryClient = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries").mockResolvedValue();
    invalidateForChange(client, { repositoryId: 4, scopes: ["worktree"], worktreePaths: ["a.rs"] });
    const diffs = () => spy.mock.calls.map((call) => call[0]).filter((filters) => filters?.queryKey?.[2] === "diff");
    expect(diffs()).toHaveLength(0);
    await Promise.resolve();
    expect(diffs()).toHaveLength(1);
    const isRead = (path: string): boolean | undefined => diffs()[0]?.predicate?.({ queryKey: ["repositories", 4, "diff", path, "unstaged", false] } as never);
    expect(isRead("a.rs")).toBe(true);
    expect(isRead("b.rs")).toBe(false);
  });

  it("deduplicates only the edits seen during each overlapping worktree read", async () => {
    const client = createQueryClient();
    const status = (...paths: string[]): StatusSnapshot => ({
      branch: { head: "main", oid: "abc", upstream: null, ahead: 0, behind: 0 },
      files: paths.map((path) => ({ path, originalPath: null, staged: null, unstaged: "modified", conflicted: false })),
      inProgress: "none",
    });
    client.setQueryData(queryKeys.status(4), status());
    client.setQueryData(queryKeys.status(5), status());
    const spy = vi.spyOn(client, "invalidateQueries").mockResolvedValue();
    const paths = ["a.rs", "b.rs", "c.rs"];
    invalidateForChange(client, { repositoryId: 4, scopes: ["worktree"], worktreePaths: paths });
    client.setQueryData(queryKeys.status(4), status("a.rs"));
    invalidateForChange(client, { repositoryId: 4, scopes: ["worktree"], worktreePaths: null });
    client.setQueryData(queryKeys.status(4), status("a.rs", "b.rs"));
    client.setQueryData(queryKeys.status(5), status("c.rs"));
    spy.mockClear();
    await Promise.resolve();
    const refreshed = () => spy.mock.calls.flatMap(([filters]) =>
      filters?.queryKey?.[2] === "diff"
        ? [paths.filter((path) => filters.predicate?.({ queryKey: queryKeys.diff(4, path, "unstaged", false) } as never) ?? true)]
        : [],
    );
    expect(refreshed()).toEqual([["c.rs"], ["a.rs", "c.rs"]]);
    spy.mockClear();
    invalidateForChange(client, { repositoryId: 4, scopes: ["worktree"], worktreePaths: paths });
    await Promise.resolve();
    expect(refreshed()).toEqual([paths]);
    client.clear();
  });

  it("skips a duplicate diff refetch when followStatus already refreshed the changed file", async () => {
    const { ipc } = await import("./ipc");
    const statusOf = (indexId: string): StatusSnapshot => ({
      branch: { head: "main", oid: "abc", upstream: null, ahead: 0, behind: 0 },
      files: [{ path: "a.rs", originalPath: null, staged: null, unstaged: "modified", conflicted: false, indexId }],
      inProgress: "none",
    });
    const client: QueryClient = createQueryClient();
    client.setQueryData(queryKeys.status(4), statusOf("1"));
    vi.mocked(ipc.repositoryStatus).mockResolvedValueOnce(statusOf("2"));
    let diffReads = 0;
    const stopStatus = new QueryObserver(client, {
      queryKey: queryKeys.status(4),
      queryFn: () => ipc.repositoryStatus(4),
      staleTime: Infinity,
    }).subscribe(() => {});
    const stopDiff = new QueryObserver(client, {
      queryKey: queryKeys.diff(4, "a.rs", "unstaged", false),
      queryFn: () => {
        diffReads += 1;
        return diffReads;
      },
      initialData: 0,
      staleTime: Infinity,
    }).subscribe(() => {});

    invalidateForChange(client, { repositoryId: 4, scopes: ["worktree"], worktreePaths: ["a.rs"] });
    await vi.waitFor(() => expect(diffReads).toBe(1));
    await Promise.resolve();
    expect(diffReads).toBe(1);
    stopStatus();
    stopDiff();
  });
});

describe("useRepositoryWatcher visibility pausing", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    listeners.clear();
  });

  it("defers invalidations while hidden and flushes once visible again", async () => {
    const client: QueryClient = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries").mockResolvedValue();
    Object.defineProperty(document, "hidden", { value: true, configurable: true });

    renderHook(() => useRepositoryWatcher(4), {
      wrapper: ({ children }) => QueryClientProvider({ client, children }),
    });
    await act(async () => {
      await Promise.resolve();
    });

    const handler = listeners.get("repository-changed");
    expect(handler).toBeDefined();
    handler?.({ payload: { repositoryId: 4, scopes: ["worktree"], worktreePaths: ["src/a.rs"] } });
    handler?.({ payload: { repositoryId: 4, scopes: ["refs"] } });
    expect(spy).not.toHaveBeenCalled();

    Object.defineProperty(document, "hidden", { value: false, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(spy).toHaveBeenCalled();
  });
});
