import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { HeadState, RefEntry } from "../../services/types";
import { branchInk } from "./lines";
import { RefNames, refsByCommit } from "./RefNames";

const OID = "a".repeat(40);
const ink = branchInk(undefined, false);
const head: HeadState = { kind: "branch", name: "main" };
function ref(kind: RefEntry["kind"], shortName: string, more: Partial<RefEntry> = {}): RefEntry {
  return { fullName: `refs/${kind}/${shortName}`, shortName, kind, oid: OID, upstream: null, ahead: null, behind: null, upstreamGone: false, lastCommitTime: 1, lastCommitSummary: "", ...more };
}
const names = (element: HTMLElement): (string | null)[] => [...element.querySelectorAll(".sr-only")].map((label) => label.textContent);

afterEach(cleanup);

describe("branch and tag names", () => {
  it("puts the current branch first, then the other ones here, the remote ones and the tags", () => {
    const list = refsByCommit([ref("tag", "v1"), ref("remote", "origin/main"), ref("local", "alpha"), ref("local", "main")], head).get(OID);
    expect(list?.map((entry) => entry.shortName)).toEqual(["main", "alpha", "origin/main", "v1"]);
  });

  it("says what kind each one is, and names those it has no room for", () => {
    const { container } = render(<RefNames refs={[ref("local", "main"), ref("remote", "origin/main"), ref("tag", "v1")]} head={head} detachedHead={false} ink={ink} />);
    expect(names(container)).toEqual(["current branch main", "remote branch origin/main"]);
    expect(screen.getByText("+1").title).toBe("tag v1");
  });

  it("keeps a short first name whole, and the end of a long one", () => {
    render(<RefNames refs={[ref("local", "main"), ref("local", "feature/keep-the-sync-button-in-one-place")]} head={head} detachedHead={false} ink={ink} />);
    expect(screen.getByTitle("current branch main").className).toContain("shrink-0");
    const [start, end] = [...screen.getByTitle(/^branch feature/).querySelectorAll("[aria-hidden] > span")].map((part) => part.textContent);
    expect(end).toBe("ne-place");
    expect(`${start}${end}`).toBe("feature/keep-the-sync-button-in-one-place");
  });

  it("leaves none out in an opened commit, however narrow the window", () => {
    render(<RefNames refs={[ref("local", "main"), ref("tag", "v1")]} head={head} detachedHead={false} ink={ink} max={12} wraps />);
    expect(screen.getByTitle("tag v1").className).not.toContain("hidden");
  });

  it("says when the commit is checked out without a branch", () => {
    render(<RefNames refs={[]} head={{ kind: "detached", oid: OID }} detachedHead ink={ink} />);
    expect(screen.getByText("no branch")).toBeTruthy();
  });
});
