import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, type InfiniteData } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import {
  AUTO_FETCH_INITIAL_DELAY_MS,
  AUTO_FETCH_INTERVAL_MS,
  AUTO_FETCH_MIN_GAP_MS,
  forgetRepositoryNetworkState,
  handleFinished,
  networkActions,
  resetAutoFetchState,
  startOperation,
  useAutoFetch,
  whenFinished,
} from "./network";
import { ipc } from "./ipc";
import { joinPages, queryKeys, reloadLog, type LogPageParam } from "./queries";
import type { LogCommit, LogPage } from "./types";
import { useActivity } from "../stores/activity";
import { useNotices } from "../stores/notices";
import { useOperations } from "../stores/operations";

vi.mock("./ipc", () => ({
  ipc: {
    startFetch: vi.fn().mockResolvedValue({ operationId: "op-fetch-1" }),
  },
  toIpcError: (error: unknown) => (typeof error === "object" && error !== null && "kind" in error ? error : { kind: "internal", message: String(error) }),
}));

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

describe("useAutoFetch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useActivity.setState({ operations: [], unseenFailures: 0 });
    useOperations.setState({ operations: {} });
    resetAutoFetchState();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("does nothing when repositoryId is null", () => {
    renderHook(() => useAutoFetch(null));

    vi.advanceTimersByTime(AUTO_FETCH_INTERVAL_MS * 2);
    expect(ipc.startFetch).not.toHaveBeenCalled();
  });

  it("triggers background fetch shortly after opening and on the periodic interval", async () => {
    renderHook(() => useAutoFetch(42));
    expect(ipc.startFetch).not.toHaveBeenCalled();

    vi.advanceTimersByTime(AUTO_FETCH_INITIAL_DELAY_MS);
    // Background: no credential prompts, and failures are not flagged.
    expect(ipc.startFetch).toHaveBeenCalledTimes(1);
    expect(ipc.startFetch).toHaveBeenCalledWith(42, null, true, true);

    await flushMicrotasks();
    handleFinished({ operationId: "op-fetch-1", repositoryId: 42, outcome: "succeeded", error: null, unchanged: true }, null);

    vi.advanceTimersByTime(AUTO_FETCH_INTERVAL_MS);
    expect(ipc.startFetch).toHaveBeenCalledTimes(2);
  });

  it("fetches on window focus while respecting the minimum gap between fetches", async () => {
    renderHook(() => useAutoFetch(42));

    vi.advanceTimersByTime(AUTO_FETCH_INITIAL_DELAY_MS);
    expect(ipc.startFetch).toHaveBeenCalledTimes(1);

    // A focus event while the fetch is still in flight is skipped by the busy check.
    window.dispatchEvent(new Event("focus"));
    expect(ipc.startFetch).toHaveBeenCalledTimes(1);

    await flushMicrotasks();
    handleFinished({ operationId: "op-fetch-1", repositoryId: 42, outcome: "succeeded", error: null, unchanged: true }, null);

    window.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(AUTO_FETCH_MIN_GAP_MS - 1);
    window.dispatchEvent(new Event("focus"));
    expect(ipc.startFetch).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    window.dispatchEvent(new Event("focus"));
    expect(ipc.startFetch).toHaveBeenCalledTimes(2);
  });

  it("does not stamp lastFetchedAt when a fetch fails", async () => {
    renderHook(() => useAutoFetch(42));

    vi.advanceTimersByTime(AUTO_FETCH_INITIAL_DELAY_MS);
    expect(ipc.startFetch).toHaveBeenCalledTimes(1);

    await flushMicrotasks();
    handleFinished(
      { operationId: "op-fetch-1", repositoryId: 42, outcome: "failed", error: { kind: "git_command_failed", message: "offline" } },
      null,
    );

    // Because the fetch failed, focus immediately retries instead of waiting AUTO_FETCH_MIN_GAP_MS.
    window.dispatchEvent(new Event("focus"));
    expect(ipc.startFetch).toHaveBeenCalledTimes(2);
  });

  it("clears lastFetchedAt and finished operations when a repository is forgotten", async () => {
    renderHook(() => useAutoFetch(42));

    vi.advanceTimersByTime(AUTO_FETCH_INITIAL_DELAY_MS);
    await flushMicrotasks();
    handleFinished({ operationId: "op-fetch-1", repositoryId: 42, outcome: "succeeded", error: null, unchanged: true }, null);
    expect(useOperations.getState().operations["op-fetch-1"]).toBeDefined();

    forgetRepositoryNetworkState(42);
    expect(useOperations.getState().operations["op-fetch-1"]).toBeUndefined();

    window.dispatchEvent(new Event("focus"));
    expect(ipc.startFetch).toHaveBeenCalledTimes(2);
  });

  it("tracks the minimum gap independently per repository", () => {
    const { rerender } = renderHook(({ id }: { id: number }) => useAutoFetch(id), {
      initialProps: { id: 42 },
    });

    vi.advanceTimersByTime(AUTO_FETCH_INITIAL_DELAY_MS);
    expect(ipc.startFetch).toHaveBeenCalledTimes(1);
    expect(ipc.startFetch).toHaveBeenLastCalledWith(42, null, true, true);

    rerender({ id: 43 });
    vi.advanceTimersByTime(AUTO_FETCH_INITIAL_DELAY_MS);
    expect(ipc.startFetch).toHaveBeenCalledTimes(2);
    expect(ipc.startFetch).toHaveBeenLastCalledWith(43, null, true, true);
  });

  it("does nothing when automatic fetching is turned off", () => {
    renderHook(() => useAutoFetch(42, false));
    vi.advanceTimersByTime(AUTO_FETCH_INTERVAL_MS * 2);
    expect(ipc.startFetch).not.toHaveBeenCalled();
  });

  it("skips auto-fetch when another sync operation is already running", () => {
    // Add a running push operation
    useOperations.getState().started({
      operationId: "op-push-1",
      kind: "push",
      label: "Push main",
      repositoryId: 42,
    });

    renderHook(() => useAutoFetch(42));

    vi.advanceTimersByTime(AUTO_FETCH_INTERVAL_MS);
    expect(ipc.startFetch).not.toHaveBeenCalled();
  });

  it("skips auto-fetch when a remote branch deletion is running", () => {
    useOperations.getState().started({
      operationId: "op-del-1",
      kind: "delete_remote_branch",
      label: "Delete origin/old",
      repositoryId: 42,
    });

    renderHook(() => useAutoFetch(42));

    vi.advanceTimersByTime(AUTO_FETCH_INTERVAL_MS);
    expect(ipc.startFetch).not.toHaveBeenCalled();
  });

  it("classifies a failed operation with null error as failed, forgets non-fetch ops, and keeps only the latest succeeded fetch", async () => {
    const pushId = await startOperation({
      kind: "push",
      label: "Push main",
      repositoryId: 9,
      start: async () => ({ operationId: "op-push-null-err" }),
    });
    handleFinished({ operationId: pushId, repositoryId: 9, outcome: "failed", error: null }, null);
    expect(useOperations.getState().operations[pushId]).toBeUndefined();
    expect(useActivity.getState().operations[0]).toMatchObject({
      outcome: "failed",
      error: { kind: "internal", message: "Operation failed." },
    });

    const fetch1 = await startOperation({
      kind: "fetch",
      label: "Fetch 1",
      repositoryId: 9,
      start: async () => ({ operationId: "op-fetch-a" }),
      background: true,
    });
    handleFinished({ operationId: fetch1, repositoryId: 9, outcome: "succeeded", error: null, unchanged: true }, null);
    const fetch2 = await startOperation({
      kind: "fetch",
      label: "Fetch 2",
      repositoryId: 9,
      start: async () => ({ operationId: "op-fetch-b" }),
      background: true,
    });
    handleFinished({ operationId: fetch2, repositoryId: 9, outcome: "succeeded", error: null, unchanged: true }, null);
    expect(useOperations.getState().operations[fetch1]).toBeUndefined();
    expect(useOperations.getState().operations[fetch2]).toBeDefined();
  });

  it("resolves whenFinished instead of hanging for untracked operation ids", async () => {
    await expect(whenFinished("missing-op")).resolves.toMatchObject({
      operationId: "missing-op",
      outcome: "failed",
      error: { kind: "internal" },
    });
  });

  it("skips query invalidation when a fetch finishes unchanged and skips diffs when refs change", async () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries").mockResolvedValue();

    const opUnchanged = await startOperation({
      kind: "fetch",
      label: "Fetch",
      repositoryId: 7,
      start: async () => ({ operationId: "op-fetch-unchanged" }),
      background: true,
    });
    handleFinished(
      { operationId: opUnchanged, repositoryId: 7, outcome: "succeeded", error: null, unchanged: true },
      client,
    );
    // Only the list of commands that ran: nothing in the repository is different.
    expect(spy.mock.calls.map((call) => JSON.stringify((call[0] as { queryKey: unknown }).queryKey))).toEqual([JSON.stringify(queryKeys.commandHistory)]);

    const opChanged = await startOperation({
      kind: "fetch",
      label: "Fetch",
      repositoryId: 7,
      start: async () => ({ operationId: "op-fetch-changed" }),
      background: true,
    });
    handleFinished(
      { operationId: opChanged, repositoryId: 7, outcome: "succeeded", error: null, unchanged: false },
      client,
    );
    const keys = spy.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey: unknown }).queryKey));
    expect(keys).toContain(JSON.stringify(["repositories", 7, "refs"]));
    expect(keys).toContain(JSON.stringify(["repositories", 7, "log"]));
    expect(keys).not.toContain(JSON.stringify(["repositories", 7, "diff"]));
    expect(keys).not.toContain(JSON.stringify(["repositories", 7, "totals"]));
  });
});

describe("one thing at a time", () => {
  const start = ipc.startFetch as unknown as ReturnType<typeof vi.fn>;
  let next = 100;
  beforeEach(() => {
    useActivity.setState({ operations: [], unseenFailures: 0 });
    useNotices.setState({ notice: null });
    useOperations.setState({ operations: {} });
    start.mockReset().mockImplementation(async () => ({ operationId: `op-${next++}` }));
  });
  const end = (operationId: string): void => handleFinished({ operationId, repositoryId: 5, outcome: "succeeded", error: null }, null);
  const text = (): string | undefined => useNotices.getState().notice?.text;

  it("does not start the same again while it runs or starts, and is silent about it", async () => {
    const actions = networkActions(5);
    const first = actions.fetch(null);
    // Not answered yet: a double click.
    await expect(actions.fetch(null)).rejects.toMatchObject({ kind: "operation_in_progress" });
    const id: string = await first;
    await expect(actions.fetch(null)).rejects.toMatchObject({ kind: "operation_in_progress" });
    expect(start).toHaveBeenCalledTimes(1);
    expect(text()).toBeUndefined();
    end(id);
    await expect(actions.fetch(null)).resolves.toMatch(/^op-/);
  });

  it("says what is in the way of something else, but only in the same repository", async () => {
    const id: string = await networkActions(5).fetch(null);
    await expect(networkActions(5).fetch("backup")).rejects.toMatchObject({ kind: "operation_in_progress" });
    expect(text()).toBe("Fetch backup did not start: “Fetch all remotes” is still running.");
    await expect(networkActions(6).fetch(null)).resolves.toMatch(/^op-/);
    end(id);
  });

  it("does not let an automatic fetch stand in the way", async () => {
    await networkActions(5).fetch(null, true, true);
    await expect(networkActions(5).fetch(null)).resolves.toMatch(/^op-/);
  });

  it("goes on after a start that failed", async () => {
    start.mockRejectedValueOnce(new Error("no"));
    await expect(networkActions(5).fetch(null)).rejects.toBeTruthy();
    await expect(networkActions(5).fetch(null)).resolves.toMatch(/^op-/);
  });
});

describe("reading the history again", () => {
  const commits = (from: number, count: number): LogCommit[] =>
    Array.from({ length: count }, (_, index) => ({ oid: String(from + index), parents: [], summary: "", authorName: "", authorEmail: "", authorTime: 0, committerTime: 0 }));
  const loaded = (...counts: number[]): InfiniteData<LogPage, LogPageParam> => {
    let skip = 0;
    const pages: LogPage[] = [];
    const pageParams: LogPageParam[] = [];
    counts.forEach((count, index) => {
      pages.push({ commits: commits(skip, count), hasMore: index < counts.length - 1 });
      pageParams.push({ skip, cursor: null });
      skip += count;
    });
    return { pages, pageParams };
  };

  it("joins the loaded pages without losing or moving a commit", () => {
    const before = loaded(200, 200, 200, 150);
    const after = joinPages(before);
    expect(after.pages.length).toBeLessThan(before.pages.length);
    expect(after.pages.flatMap((page) => page.commits.map((commit) => commit.oid))).toEqual(before.pages.flatMap((page) => page.commits.map((commit) => commit.oid)));
    expect(after.pages.at(-1)?.hasMore).toBe(false);
    // Each page is asked for again from where it begins, and at least as long as it was.
    after.pages.forEach((page, index) => {
      const { skip, limit } = after.pageParams[index] as LogPageParam;
      expect(skip).toBe(after.pages.slice(0, index).reduce((sum, earlier) => sum + earlier.commits.length, 0));
      expect(limit).toBeGreaterThanOrEqual(page.commits.length);
    });
  });

  it("leaves a single page alone", () => {
    const one = loaded(80);
    expect(joinPages(one)).toBe(one);
  });

  it("keeps on screen what is loaded while it is read again", async () => {
    const client = new QueryClient();
    const key = [...queryKeys.logAll(7), "HEAD"];
    client.setQueryData(key, loaded(200, 200));
    await reloadLog(client, 7);
    const data = client.getQueryData<InfiniteData<LogPage, LogPageParam>>(key);
    expect(data?.pages.flatMap((page) => page.commits)).toHaveLength(400);
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });
});
