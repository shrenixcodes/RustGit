import { describe, expect, it } from "vitest";
import { commitKey, fetchKey, nextStepFor, pullKey, pushKey } from "./nextStep";
import type { BranchStatus, FileStatus, RefEntry, Remote, StatusSnapshot } from "../services/types";

const origin = { name: "origin", fetchUrl: "x", pushUrl: null } as unknown as Remote;
const branch = (values: Partial<BranchStatus> = {}): BranchStatus => ({ head: "main", oid: "a".repeat(40), upstream: "origin/main", ahead: 0, behind: 0, ...values });
const ref = (values: Partial<RefEntry>): RefEntry => ({ fullName: "refs/heads/main", shortName: "main", kind: "local", oid: "a", upstream: "origin/main", ahead: 0, behind: 0, upstreamGone: false, lastCommitTime: 0, lastCommitSummary: "", ...values });

describe("the next step", () => {
  it("follows from the branch, its upstream and the remotes", () => {
    const step = (values: Partial<BranchStatus>, remotes = [origin], refs: RefEntry[] = []) => nextStepFor(branch(values), remotes, refs);
    expect(step({}, [])).toBe("publish_repository");
    expect(step({ upstream: null })).toBe("publish_branch");
    expect(step({}, [origin], [ref({ upstreamGone: true })])).toBe("publish_branch");
    expect(step({}, [origin], [ref({ shortName: "other", upstreamGone: true })])).toBe("fetch");
    expect(step({ ahead: 2, behind: 3 })).toBe("sync");
    expect(step({ behind: 3 })).toBe("pull");
    expect(step({ ahead: 2 })).toBe("push");
    expect(step({})).toBe("fetch");
  });

  it("offers nothing to push where there is no commit or no branch", () => {
    expect(nextStepFor(branch({ oid: null, upstream: null }), [origin], [])).toBe("fetch");
    expect(nextStepFor(branch({ head: null, upstream: null }), [origin], [])).toBe("fetch");
  });
});

describe("what the keys say", () => {
  const keys = (values: Partial<BranchStatus>, remotes = [origin]) => {
    const state: BranchStatus = branch(values);
    const step = nextStepFor(state, remotes, []);
    return [pullKey(step, state), pushKey(step, state)] as const;
  };

  it("counts what there is to pull and to push, and lights up", () => {
    const [pull, push] = keys({ behind: 1 });
    expect(pull).toMatchObject({ sub: "1 commit", title: "Get 1 commit from origin/main", lit: true, idle: false });
    // Without anything to push the key is not for pressing; a pull may still find something.
    expect(push).toMatchObject({ sub: "all pushed", lit: false, idle: true });
    expect(keys({})[0]).toMatchObject({ sub: "up to date", lit: false, idle: false });
    expect(keys({ ahead: 1_280 })[1]).toMatchObject({ sub: "1,280", title: "Push 1,280 commits to origin/main" });
  });

  it("pulls first when both sides have new commits", () => {
    expect(keys({ ahead: 2, behind: 3 })[1]).toMatchObject({ label: "push", sub: "pulls first", title: "Get 3 commits from origin/main, then push 2 commits", lit: true });
  });

  it("publishes what is only on this computer", () => {
    expect(keys({ upstream: null })).toMatchObject([{ sub: "local only", idle: true }, { label: "publish", sub: "new branch", lit: true }]);
    expect(keys({}, [])).toMatchObject([{ sub: "no remote", idle: true }, { label: "publish", sub: "repository", lit: true }]);
    expect(keys({ head: null, upstream: null })).toMatchObject([{ sub: "no branch", idle: true }, { sub: "no branch", idle: true }]);
  });

  it("names the remote until it was asked, and then says when", () => {
    expect(fetchKey([origin], null)).toMatchObject({ sub: "origin", idle: false });
    expect(fetchKey([origin, { ...origin, name: "fork" }], null).sub).toBe("2 remotes");
    expect(fetchKey([origin], Date.now() - 125_000).sub).toBe("2 min ago");
    // Somebody left RustGit open over night: there is only room for the day.
    expect(fetchKey([origin], Date.now() - 40 * 3_600_000).sub).not.toMatch(/\d:\d/);
    expect(fetchKey([], null)).toMatchObject({ sub: "no remote", idle: true });
  });

  it("says how much the next commit takes, or what is in the way", () => {
    const file = (values: Partial<FileStatus>): FileStatus => ({ path: "a", originalPath: null, staged: null, unstaged: "modified", conflicted: false, ...values }) as FileStatus;
    const key = (files: FileStatus[], inProgress: StatusSnapshot["inProgress"] = "none", amending = false) => commitKey({ branch: branch(), files, inProgress }, amending);
    expect(key([])).toMatchObject({ label: "commit", sub: "no changes", lit: false });
    expect(key([file({}), file({ path: "b" })])).toMatchObject({ sub: "none staged", lit: false });
    expect(key([file({ staged: "modified", unstaged: null }), file({ path: "b" })])).toMatchObject({ sub: "1 file", lit: true });
    expect(key([file({ conflicted: true })], "merging")).toMatchObject({ sub: "1 conflict", lit: false });
    expect(key([], "merging")).toMatchObject({ sub: "the merge", lit: true });
    expect(key([], "none", true)).toMatchObject({ label: "amend", sub: "last commit", lit: true });
  });
});
