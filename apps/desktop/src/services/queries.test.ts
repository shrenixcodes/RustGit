import { afterEach, describe, expect, it, vi } from "vitest";
import { MutationObserver, onlineManager, QueryObserver, type QueryClient } from "@tanstack/react-query";
import { createQueryClient, queryKeys } from "./queries";
import { useActivity } from "../stores/activity";
import type { ChangeKind, FileStatus, StatusSnapshot, WorkingDiffSide } from "./types";

afterEach(() => {
  vi.useRealTimers();
  onlineManager.setOnline(true);
  useActivity.setState({ operations: [], unseenFailures: 0 });
});

describe("without a network", () => {
  it("still reads the repository and still changes it", async () => {
    onlineManager.setOnline(false);
    const client = createQueryClient();
    await expect(client.fetchQuery({ queryKey: ["status"], queryFn: () => "read" })).resolves.toBe("read");
    const commit = client.getMutationCache().build(client, { mutationFn: async () => "committed" });
    await expect(commit.execute(undefined)).resolves.toBe("committed");
  });
});

describe("when the status of a repository is replaced", () => {
  const file = (path: string, staged: ChangeKind | null, unstaged: ChangeKind | null, indexId: string): FileStatus => ({ path, originalPath: null, staged, unstaged, conflicted: false, indexId });
  const status = (oid: string, files: FileStatus[]): StatusSnapshot => ({ branch: { head: "main", oid, upstream: null, ahead: 0, behind: 0 }, files, inProgress: "none" });

  /** Opens every diff of `before` and returns which are read again once Git says `after`. */
  function readAgain(before: StatusSnapshot, after: StatusSnapshot, client: QueryClient = createQueryClient()): string[] {
    client.setQueryData(queryKeys.status(1), before);
    const read: string[] = [];
    const close = before.files.flatMap(({ path, ...sides }) =>
      (["staged", "unstaged"] as const satisfies readonly WorkingDiffSide[])
        .filter((side) => sides[side] !== null)
        .map((side) =>
          new QueryObserver(client, { queryKey: queryKeys.diff(1, path, side, false), queryFn: () => read.push(`${path} ${side}`), initialData: 0, staleTime: Infinity }).subscribe(() => {}),
        ),
    );
    client.setQueryData(queryKeys.status(1), after);
    close.forEach((stop) => stop());
    return read;
  }

  it("reads the diffs of a file again of which more was staged, and no others", () => {
    const other: FileStatus = file("other.rs", null, "modified", "1");
    expect(readAgain(status("a", [file("some.rs", "modified", "modified", "1"), other]), status("a", [file("some.rs", "modified", "modified", "2"), other]))).toEqual(["some.rs staged", "some.rs unstaged"]);
  });

  it("reads nothing again when Git only says the same once more", () => {
    const same = (): StatusSnapshot => status("a", [file("some.rs", "modified", "modified", "1")]);
    expect(readAgain(same(), same())).toEqual([]);
  });

  it("compares what is staged with a new commit, and leaves other files alone", () => {
    const files: FileStatus[] = [file("staged.rs", "modified", null, "1"), file("other.rs", null, "modified", "1")];
    expect(readAgain(status("a", files), status("b", files))).toEqual(["staged.rs staged"]);
  });

  it("does not ask for a side that is gone, but does not trust it either when it comes back", () => {
    const client: QueryClient = createQueryClient();
    expect(readAgain(status("a", [file("some.rs", null, "modified", "1")]), status("a", [file("some.rs", "modified", null, "2")]), client)).toEqual([]);
    expect(client.getQueryState(queryKeys.diff(1, "some.rs", "unstaged", false))?.isInvalidated).toBe(true);
  });

  it("refreshes only matching untracked directories without matching sibling prefixes", () => {
    const client: QueryClient = createQueryClient();
    client.setQueryData(queryKeys.status(1), status("a", []));
    client.setQueryData(queryKeys.untrackedDir(1, "src"), { files: [], truncated: false });
    client.setQueryData(queryKeys.untrackedDir(1, "src2"), { files: [], truncated: false });
    client.setQueryData(queryKeys.status(1), status("a", [file("src/new.ts", null, "untracked", "1")]));
    expect(client.getQueryState(queryKeys.untrackedDir(1, "src"))?.isInvalidated).toBe(true);
    expect(client.getQueryState(queryKeys.untrackedDir(1, "src2"))?.isInvalidated).toBe(false);
  });
});

describe("activity tracking for mutations", () => {
  it("releases old results without losing queued staging, observed results or activity", async () => {
    vi.useFakeTimers();
    const client = createQueryClient();
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    const started: number[] = [];
    const observer = new MutationObserver(client, {
      scope: { id: "staging-12" },
      meta: { operation: "Stage file", repositoryId: 12 },
      mutationFn: async (step: number) => {
        started.push(step);
        if (step === 1) await waiting;
        return step;
      },
    });
    const stop = observer.subscribe(() => {});
    const first = observer.mutate(1);
    const second = observer.mutate(2);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(started).toEqual([1]);
    expect(client.isMutating()).toBe(2);
    release();
    await expect(Promise.all([first, second])).resolves.toEqual([1, 2]);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(client.getMutationCache().getAll().map((entry) => entry.state.data)).toEqual([2]);
    expect(observer.getCurrentResult().data).toBe(2);
    stop();
    await vi.advanceTimersByTimeAsync(11_000);
    expect(client.getMutationCache().getAll()).toHaveLength(0);
    expect(useActivity.getState().operations.map((entry) => entry.outcome)).toEqual(["succeeded", "succeeded"]);
  });

  it("records repositoryId from mutation meta when variables omit an id", async () => {
    const client: QueryClient = createQueryClient();
    const mutation = client.getMutationCache().build(client, {
      meta: { operation: "Stage file", repositoryId: 12 },
      mutationFn: async (_vars: { kind: string }) => "ok",
    });
    await mutation.execute({ kind: "stage_all" });
    expect(useActivity.getState().operations[0]).toMatchObject({
      label: "Stage file",
      repositoryId: 12,
      outcome: "succeeded",
    });
  });
});
