import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { invalidateForChange, useRepositoryWatcher } from "./repositoryEvents";
import { queryKeys } from "./queries";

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

function invalidatedKeys(scopes: Parameters<typeof invalidateForChange>[1]["scopes"]): unknown[] {
  const client: QueryClient = new QueryClient();
  const spy = vi.spyOn(client, "invalidateQueries").mockResolvedValue();
  invalidateForChange(client, { repositoryId: 4, scopes });
  return spy.mock.calls.map((call) => (call[0] as { queryKey: unknown }).queryKey);
}

describe("invalidateForChange", () => {
  it("refreshes status, diffs and totals for working tree changes", () => {
    expect(invalidatedKeys(["worktree"])).toEqual([
      ["repositories", 4, "status"],
      ["repositories", 4, "diff"],
      ["repositories", 4, "totals"],
    ]);
  });

  it("refreshes refs and history for reference changes", () => {
    expect(invalidatedKeys(["refs"])).toEqual([
      ["repositories", 4, "refs"],
      ["repositories", 4, "log"],
      ["repositories", 4, "stashes"],
      ["repositories", 4, "worktrees"],
    ]);
  });

  it("refreshes everything affected when HEAD moves", () => {
    expect(invalidatedKeys(["head"])).toEqual([
      ["repositories", 4, "status"],
      ["repositories", 4, "diff"],
      ["repositories", 4, "totals"],
      ["repositories", 4, "commit-context"],
      ["repositories", 4, "refs"],
      ["repositories", 4, "log"],
      ["repositories", 4, "stashes"],
      ["repositories", 4, "worktrees"],
    ]);
  });

  it("refreshes commit identity, refs and remotes for config changes", () => {
    expect(invalidatedKeys(["config"])).toEqual([
      ["repositories", 4, "commit-context"],
      ["repositories", 4, "refs"],
      ["repositories", 4, "remotes"],
    ]);
  });

  it("refreshes commit context only once when HEAD and config change together", () => {
    expect(invalidatedKeys(["head", "config"]).filter(
      (key) => JSON.stringify(key) === JSON.stringify(["repositories", 4, "commit-context"]),
    )).toHaveLength(1);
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

  it("reloads only diffs whose status or worktree path changed when cached status exists", async () => {
    const client: QueryClient = new QueryClient();
    client.setQueryData(queryKeys.status(4), {
      branch: { head: "main", oid: "1", upstream: null, ahead: 0, behind: 0 },
      files: [
        { path: "a.rs", originalPath: null, staged: null, unstaged: "modified", conflicted: false },
        { path: "b.rs", originalPath: null, staged: null, unstaged: "modified", conflicted: false },
      ],
      inProgress: "none",
    });
    const spy = vi.spyOn(client, "invalidateQueries").mockImplementation(async (options) => {
      if (JSON.stringify(options?.queryKey) === JSON.stringify(queryKeys.status(4))) {
        client.setQueryData(queryKeys.status(4), {
          branch: { head: "main", oid: "1", upstream: null, ahead: 0, behind: 0 },
          files: [
            { path: "a.rs", originalPath: null, staged: null, unstaged: "modified", conflicted: false },
            { path: "b.rs", originalPath: null, staged: "modified", unstaged: null, conflicted: false },
          ],
          inProgress: "none",
        });
      }
    });

    invalidateForChange(client, {
      repositoryId: 4,
      scopes: ["worktree"],
      worktreePaths: ["a.rs"],
    });
    await Promise.resolve();

    const invalidated = spy.mock.calls.map((call) => call[0]);
    const diffCalls = invalidated.filter(
      (opt) => (opt?.queryKey as unknown[])?.[2] === "diff",
    );
    expect(diffCalls.length).toBe(1);
    const predicate = diffCalls[0]?.predicate;
    expect(typeof predicate).toBe("function");
    expect(predicate?.({ queryKey: ["repositories", 4, "diff", "a.rs", "unstaged", false] } as never)).toBe(true);
    expect(predicate?.({ queryKey: ["repositories", 4, "diff", "b.rs", "unstaged", false] } as never)).toBe(true);
    expect(predicate?.({ queryKey: ["repositories", 4, "diff", "c.rs", "unstaged", false] } as never)).toBe(false);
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
