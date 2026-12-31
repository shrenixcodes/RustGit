import { beforeEach, describe, expect, it } from "vitest";
import type { ConflictDraft } from "../thread/conflicts";
import { EMPTY_DRAFT, useUi } from "./ui";
import { useWorkspace } from "./workspace";

beforeEach(() => {
  localStorage.clear();
  useUi.setState({ commitDrafts: {}, conflictDrafts: {}, paletteOpen: false, sheet: null, switcher: null });
});

describe("commit drafts", () => {
  it("merges consecutive field updates without losing earlier ones", () => {
    // Two updates issued before any re-render, as when fields change in quick succession.
    useUi.getState().updateCommitDraft(1, { summary: "Title" });
    useUi.getState().updateCommitDraft(1, { description: "Body" });
    expect(useUi.getState().commitDrafts[1]).toEqual({ ...EMPTY_DRAFT, summary: "Title", description: "Body" });
  });

  it("keeps drafts per repository", () => {
    useUi.getState().updateCommitDraft(1, { summary: "one" });
    useUi.getState().updateCommitDraft(2, { summary: "two" });
    expect(useUi.getState().commitDrafts[1]?.summary).toBe("one");
    expect(useUi.getState().commitDrafts[2]?.summary).toBe("two");
  });

  it("stops persisting drafts after a repository is forgotten without erasing its saved entry", () => {
    useUi.getState().loadCommitDraft(7, "D:/code/gone");
    useUi.getState().setCommitDraft(7, { ...EMPTY_DRAFT, summary: "keep me" });
    useUi.getState().forgetDrafts(7);
    useUi.getState().setCommitDraft(7, EMPTY_DRAFT);
    expect(JSON.parse(localStorage.getItem("rustgit.drafts") ?? "{}")).toEqual({
      "D:/code/gone": { summary: "keep me", description: "" },
    });
  });
});

describe("unfinished conflicts", () => {
  const draft = {} as ConflictDraft;

  it("are forgotten with the conflict, and only in their own repository", () => {
    const { setConflictDraft, keepConflictDrafts } = useUi.getState();
    setConflictDraft(1, "a.ts", draft);
    setConflictDraft(1, "b.ts", draft);
    setConflictDraft(2, "a.ts", draft);
    keepConflictDrafts(1, ["b.ts"]);
    expect(Object.keys(useUi.getState().conflictDrafts[1] ?? {})).toEqual(["b.ts"]);
    expect(Object.keys(useUi.getState().conflictDrafts[2] ?? {})).toEqual(["a.ts"]);
  });

  it("change nothing when all of them are still there", () => {
    useUi.getState().setConflictDraft(1, "a.ts", draft);
    const before = useUi.getState();
    before.keepConflictDrafts(1, ["a.ts", "c.ts"]);
    expect(useUi.getState()).toBe(before);
  });
});

describe("what covers the thread", () => {
  it("makes room for a commit that is to be seen", () => {
    useUi.setState({ search: "fix", sheet: "stashes", paletteOpen: true, reveal: null });
    useUi.getState().revealCommit("abc", "map");
    expect(useUi.getState()).toMatchObject({ search: "", sheet: null, paletteOpen: false, reveal: { oid: "abc", on: "map" } });
  });

  it("makes room for the next commit and for the search, and each request counts", () => {
    useUi.setState({ sheet: "settings", commitRequest: { at: 0, amend: false } });
    useUi.getState().requestCommitFocus();
    useUi.getState().requestCommitFocus(true);
    expect(useUi.getState()).toMatchObject({ sheet: null, commitRequest: { at: 2, amend: true } });
    useUi.setState({ sheet: "settings", searchFocusRequest: 4 });
    useUi.getState().requestSearchFocus();
    expect(useUi.getState()).toMatchObject({ sheet: null, searchFocusRequest: 5 });
  });

  it("closes the command palette and switcher when opening a sheet", () => {
    useUi.setState({ paletteOpen: true, switcher: "branch", sheet: null });
    useUi.getState().setSheet("settings");
    expect(useUi.getState()).toMatchObject({ sheet: "settings", switcher: null, paletteOpen: false });
  });

  it("forgets what was asked of a repository when another one is opened", () => {
    useWorkspace.setState({ activeRepositoryId: 1 });
    useUi.setState({ search: "fix", compare: { base: "a", head: "b" }, reveal: { oid: "abc", on: "thread" }, switcher: "branch" });
    useWorkspace.setState({ activeRepositoryId: 2 });
    expect(useUi.getState()).toMatchObject({ search: "", compare: null, reveal: null, switcher: null });
  });
});
