import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HeadState, RefEntry, Remote } from "../../services/types";

const invokeMock = vi.fn().mockResolvedValue({ operationId: "push-1" });
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));

const { branchItems, describeUpstream } = await import("./branchItems");
const { useGitAction } = await import("../../stores/gitAction");
const { useUi } = await import("../../stores/ui");

const head: HeadState = { kind: "branch", name: "main" };
const remotes: readonly Remote[] = [{ name: "origin", fetchUrl: "https://example.invalid/a.git", pushUrl: null }];
const ref = (kind: RefEntry["kind"], shortName: string, more: Partial<RefEntry> = {}): RefEntry => ({ fullName: `refs/${kind}/${shortName}`, shortName, kind, oid: "a".repeat(40), upstream: null, ahead: null, behind: null, upstreamGone: false, lastCommitTime: 1, lastCommitSummary: "", ...more });
const labels = (entry: RefEntry, place = {}): string[] => branchItems(entry, { repositoryId: 1, head, remotes, ...place }).map((item) => item.label);
const run = (entry: RefEntry, label: string): void => branchItems(entry, { repositoryId: 1, head, remotes }).find((item) => item.label === label)?.run();

beforeEach(() => {
  invokeMock.mockClear();
  useGitAction.setState({ action: null });
});

describe("what one can do with a branch", () => {
  it("offers nothing that makes no sense for the branch that is checked out", () => {
    expect(labels(ref("local", "main", { upstream: "origin/main", ahead: 0, behind: 0 }))).toEqual(["New branch from here…", "Push to origin/main", "Set upstream…", "Rename…"]);
  });

  it("offers to switch, join, compare and delete the others", () => {
    expect(labels(ref("local", "feature"))).toEqual(["Switch", "Merge into main…", "Rebase main onto it…", "Compare with main", "New branch from here…", "Publish…", "Set upstream…", "Rename…", "Delete…"]);
  });

  it("offers nothing about remotes where there are none, and no joining without a branch", () => {
    expect(labels(ref("local", "feature"), { remotes: [] })).not.toContain("Publish…");
    const detached: HeadState = { kind: "detached", oid: "b".repeat(40) };
    expect(labels(ref("local", "feature"), { head: detached }).slice(0, 2)).toEqual(["Switch", "Compare with the current commit"]);
  });

  it("deletes a remote branch where it is", () => {
    run(ref("remote", "origin/feature/x"), "Delete on origin…");
    expect(useGitAction.getState().action).toEqual({ kind: "delete_remote", remote: "origin", branch: "feature/x" });
  });

  it("only compares a tag, or begins a branch there", () => {
    expect(labels(ref("tag", "v1"))).toEqual(["New branch from here…", "Compare with main"]);
    run(ref("tag", "v1"), "Compare with main");
    expect(useUi.getState()).toMatchObject({ sheet: "compare", compare: { base: "main", head: "v1" } });
  });

  it("publishes a branch again whose remote one is gone, and pushes only what is new", () => {
    expect(labels(ref("local", "feature", { upstream: "origin/feature", upstreamGone: true }))).toContain("Publish…");
    const push = (ahead: number) => branchItems(ref("local", "feature", { upstream: "origin/feature", ahead, behind: 0 }), { repositoryId: 1, head, remotes }).find((item) => item.id === "push");
    expect(push(0)?.disabled).toBe(true);
    expect(push(2)?.disabled).toBe(false);
    push(2)?.run();
    expect(invokeMock).toHaveBeenCalledWith("start_push", { remote: null, id: 1, branch: "feature", setUpstream: false, forceWithLease: false });
  });

  it("says how a branch stands to the one it follows", () => {
    expect(describeUpstream(ref("local", "a"))).toBe("not published");
    expect(describeUpstream(ref("local", "a", { upstream: "origin/a", upstreamGone: true }))).toBe("origin/a is gone");
    expect(describeUpstream(ref("local", "a", { upstream: "origin/a", ahead: 1, behind: 2 }))).toBe("2 to pull, 1 to push (origin/a)");
    expect(describeUpstream(ref("local", "a", { upstream: "origin/a", ahead: 0, behind: 0 }))).toBe("same as origin/a");
  });
});
