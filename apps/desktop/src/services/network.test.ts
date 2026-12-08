import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import {
  AUTO_FETCH_INITIAL_DELAY_MS,
  AUTO_FETCH_INTERVAL_MS,
  AUTO_FETCH_MIN_GAP_MS,
  handleFinished,
  resetAutoFetchState,
  startOperation,
  useAutoFetch,
} from "./network";
import { ipc } from "./ipc";
import { useOperations } from "../stores/operations";

vi.mock("./ipc", () => ({
  ipc: {
    startFetch: vi.fn().mockResolvedValue({ operationId: "op-fetch-1" }),
  },
  toIpcError: vi.fn((e: unknown) => ({ kind: "internal", message: String(e) })),
}));

describe("useAutoFetch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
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

  it("triggers background fetch shortly after opening and on the periodic interval", () => {
    renderHook(() => useAutoFetch(42));
    expect(ipc.startFetch).not.toHaveBeenCalled();

    vi.advanceTimersByTime(AUTO_FETCH_INITIAL_DELAY_MS);
    // Background: no credential prompts, and failures are not flagged.
    expect(ipc.startFetch).toHaveBeenCalledTimes(1);
    expect(ipc.startFetch).toHaveBeenCalledWith(42, null, true, true);

    vi.advanceTimersByTime(AUTO_FETCH_INTERVAL_MS);
    expect(ipc.startFetch).toHaveBeenCalledTimes(2);
  });

  it("fetches on window focus while respecting the minimum gap between fetches", () => {
    renderHook(() => useAutoFetch(42));

    vi.advanceTimersByTime(AUTO_FETCH_INITIAL_DELAY_MS);
    expect(ipc.startFetch).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(AUTO_FETCH_MIN_GAP_MS - 1);
    window.dispatchEvent(new Event("focus"));
    expect(ipc.startFetch).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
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
    expect(spy).not.toHaveBeenCalled();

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
