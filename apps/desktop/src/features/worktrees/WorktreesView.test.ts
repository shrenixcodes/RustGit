import { describe, expect, it } from "vitest";
import { worktreeTitle } from "./WorktreesView";
import type { Worktree } from "../../services/types";

const base: Worktree = { path: "/w", head: "abcdef1234", branch: "refs/heads/topic", isMain: false, detached: false, bare: false, locked: null, prunable: null };

describe("worktreeTitle", () => {
  it("names the branch, the commit without one, or a bare repository", () => {
    expect(worktreeTitle(base)).toBe("topic");
    expect(worktreeTitle({ ...base, detached: true, branch: null })).toBe("detached at abcdef1");
    expect(worktreeTitle({ ...base, bare: true })).toBe("bare");
  });
});
