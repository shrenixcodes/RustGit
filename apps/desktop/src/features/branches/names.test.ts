import { describe, expect, it } from "vitest";
import type { RefEntry, Remote } from "../../services/types";
import { branchNameFrom, localNameFor, remoteBranches, splitRemoteRef } from "./names";

const remotes: Remote[] = ["origin", "team/one"].map((name) => ({ name, fetchUrl: null, pushUrl: null }));
const ref = (kind: RefEntry["kind"], shortName: string): RefEntry => ({
  kind, shortName, fullName: shortName, oid: "a", upstream: null, ahead: null, behind: null, upstreamGone: false, lastCommitTime: 0, lastCommitSummary: "",
});

describe("branch names", () => {
  it("splits a remote branch at the name of its remote", () => {
    expect(splitRemoteRef("origin/feature/x", remotes)).toEqual({ remote: "origin", branch: "feature/x" });
    expect(splitRemoteRef("team/one/x", remotes)).toEqual({ remote: "team/one", branch: "x" });
    expect(splitRemoteRef("origin/HEAD", remotes)).toBeNull();
    expect(localNameFor("team/one/fix", remotes)).toBe("fix");
    expect(localNameFor("gone/fix", remotes)).toBe("fix");
  });

  it("makes a name Git accepts out of anything", () => {
    expect(branchNameFrom("  Fix the login ")).toBe("Fix-the-login");
    expect(branchNameFrom("feature/new thing")).toBe("feature/new-thing");
    expect(branchNameFrom("a..b~1^2:c?*[d\\e@{f")).toBe("a-b-1-2-c-d-e-f");
    expect(branchNameFrom("/.hidden//x.lock/")).toBe("hidden/x");
    expect(branchNameFrom("--force")).toBe("force");
    expect(branchNameFrom("@")).toBe("");
    expect(branchNameFrom(" ~ ")).toBe("");
    expect(branchNameFrom("café/größe")).toBe("café/größe");
  });

  it("lists the remote branches that are not here yet", () => {
    const refs: RefEntry[] = [ref("local", "main"), ref("remote", "origin/main"), ref("remote", "origin/HEAD"), ref("remote", "origin/new"), ref("tag", "v1")];
    expect(remoteBranches(refs, remotes).map((entry) => entry.shortName)).toEqual(["origin/new"]);
  });
});
