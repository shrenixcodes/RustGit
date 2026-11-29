import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CommitContext, CommitDetails, FileDiff, FileStatus, LogCommit, RefList, StatusSnapshot } from "../services/types";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));

const { ThreadView } = await import("./ThreadView");
const { renderWithClient } = await import("../test/renderWithClient");
const { useWorkspace, LOOSE_END, commitNode, mapNode } = await import("../stores/workspace");
const { usePreferences } = await import("../stores/preferences");
const { useUi } = await import("../stores/ui");

// Test fixtures only; production data comes from the backend.
const OID = (name: string): string => name.padEnd(40, "0");
function commit(oid: string, summary: string, ...parents: string[]): LogCommit {
  return { oid, parents, summary, authorName: "Ada", authorEmail: "ada@example.invalid", authorTime: 1_700_000_000, committerTime: 1_700_000_000 };
}
const history: LogCommit[] = [
  commit(OID("aa11"), "Merge feature", OID("bb22"), OID("cc33")),
  commit(OID("cc33"), "Add feature", OID("dd44")),
  commit(OID("bb22"), "Fix main", OID("dd44")),
  commit(OID("ee55"), "Middle of main", OID("dd44")),
  commit(OID("dd44"), "Initial commit"),
];
const ref = (fullName: string, shortName: string, kind: "local" | "remote" | "tag", oid: string) => ({
  fullName, shortName, kind, oid, upstream: null, ahead: null, behind: null, upstreamGone: false, lastCommitTime: 1_700_000_000, lastCommitSummary: "",
});
const refs: RefList = {
  head: { kind: "branch", name: "main" },
  refs: [ref("refs/heads/main", "main", "local", OID("aa11")), ref("refs/heads/feature", "feature", "local", OID("cc33")), ref("refs/tags/v1", "v1", "tag", OID("dd44"))],
};
function file(path: string, staged: FileStatus["staged"], unstaged: FileStatus["unstaged"]): FileStatus {
  return { path, originalPath: null, staged, unstaged, conflicted: false };
}
function diff(side: "staged" | "unstaged", path: string): FileDiff {
  return {
    path, originalPath: null, side, status: "modified", binary: false, tooLarge: false, added: 1, deleted: 1,
    hunks: [{ header: `@@ -1 +1 @@ ${side} ${path}`, oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: [
      { kind: "delete", content: "let x = 1;", oldLine: 1, newLine: null, noNewlineAtEnd: false },
      { kind: "add", content: "let x = 2;", oldLine: null, newLine: 1, noNewlineAtEnd: false },
    ] }],
  };
}

let files: FileStatus[];
let branchError: unknown;
let stagedDiffError: unknown;
let commitContextOverride: CommitContext | null;
let refsOverride: RefList | null;

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1440;
  usePreferences.setState({ zoom: "thread", personality: "quiet" });
  useUi.setState({ search: "", commitDrafts: {}, reviewLayout: "unified", reviewIgnoreWhitespace: false });
  useWorkspace.setState({ activeRepositoryId: 1, activeRepositoryPath: "D:/x", focus: LOOSE_END, unfolded: null, selectedChange: null });
  files = [file("src/lib.rs", "modified", "modified"), file("notes.md", null, "untracked")];
  branchError = null;
  stagedDiffError = null;
  commitContextOverride = null;
  refsOverride = null;
  let context: CommitContext = { authorName: "Ada", authorEmail: "ada@example.invalid", signing: "off", head: { oid: OID("aa11"), summary: "Merge feature", message: "Merge feature\n", onUpstream: null }, inProgress: "none" };
  invokeMock.mockImplementation(async (command: string, args: Record<string, unknown>) => {
    const status: StatusSnapshot = { branch: { head: "main", oid: OID("aa11"), upstream: null, ahead: 0, behind: 0 }, files, inProgress: "none" };
    switch (command) {
      case "repository_status":
      case "stage_paths":
      case "unstage_paths":
      case "apply_hunk":
        return status;
      case "list_refs":
        return refsOverride ?? refs;
      case "list_remotes":
        return [{ name: "origin", url: "https://example.invalid/repo.git", pushUrl: null }];
      case "log_page":
        if (args.search !== null) return { commits: history.filter((c) => c.summary.toLowerCase().includes(String((args.search as { text: string }).text).toLowerCase())), hasMore: false };
        return args.skip === 0 ? { commits: history, hasMore: false } : { commits: [], hasMore: false };
      case "file_diff":
        if (args.side === "staged" && stagedDiffError !== null) throw stagedDiffError;
        return diff(args.side as "staged" | "unstaged", String(args.path));
      case "change_totals":
        return { files: [], added: 1, deleted: 1 };
      case "commit_context":
        return commitContextOverride ?? context;
      case "set_commit_identity":
        context = { ...(commitContextOverride ?? context), authorName: String(args.name).trim(), authorEmail: String(args.email).trim() };
        commitContextOverride = context;
        return context;
      case "create_commit":
        return { oid: OID("ff66"), summary: String(args.message).split("\n")[0], status };
      case "commit_details": {
        const found = history.find((c) => c.oid === args.oid);
        const details: CommitDetails = { oid: String(args.oid), parents: found?.parents ?? [], authorName: "Ada", authorEmail: "ada@example.invalid", authorTime: 1, committerName: "Ada", committerEmail: "ada@example.invalid", committerTime: 1, message: `${found?.summary ?? ""}\n\nWhy it changed.`, files: [{ path: "src/lib.rs", originalPath: null, kind: "modified", additions: 1, deletions: 0 }] };
        return details;
      }
      case "checkout_branch":
      case "create_branch":
      case "delete_branch":
      case "merge_branch":
        if (branchError !== null) throw branchError;
        return command === "merge_branch"
          ? { outcome: "fast_forward", conflicted: [], status }
          : command === "delete_branch" || command === "create_branch"
            ? (refsOverride ?? refs)
            : status;
      default:
        throw { kind: "internal", message: command };
    }
  });
});

afterEach(() => {
  cleanup();
  invokeMock.mockReset();
});

describe("the thread", () => {
  it("returns to the loose end even when it is already focused", async () => {
    renderWithClient(<ThreadView repositoryId={1} />);
    const tree = await screen.findByRole("tree", { name: "Thread" });
    tree.scrollTop = 600;
    fireEvent.scroll(tree);

    const button = screen.getByRole("button", { name: "Back to loose end" });
    expect(button.textContent).toBe("");
    await userEvent.click(button);

    expect(tree.scrollTop).toBe(0);
    expect(document.activeElement).toBe(tree);
    expect(useWorkspace.getState().focus).toBe(LOOSE_END);
    fireEvent.scroll(tree);
    expect(screen.queryByRole("button", { name: "Back to loose end" })).toBeNull();
  });

  it("returns to the loose end from a focused commit", async () => {
    useWorkspace.setState({ focus: commitNode(OID("cc33")) });
    renderWithClient(<ThreadView repositoryId={1} />);
    const tree = await screen.findByRole("tree", { name: "Thread" });
    await waitFor(() => expect(within(tree).getAllByRole("treeitem").length).toBeGreaterThan(1));
    tree.scrollTop = 600;
    fireEvent.scroll(tree);
    await userEvent.click(screen.getByRole("button", { name: "Back to loose end" }));

    expect(tree.scrollTop).toBe(0);
    expect(useWorkspace.getState().focus).toBe(LOOSE_END);
    expect(document.activeElement).toBe(tree);
  });

  it("starts with the loose end, then commits newest first, with the uncommitted link to HEAD", async () => {
    renderWithClient(<ThreadView repositoryId={1} />);
    const tree: HTMLElement = await screen.findByRole("tree", { name: "Thread" });
    await waitFor(() => expect(within(tree).getAllByRole("treeitem")).toHaveLength(6));
    const items: HTMLElement[] = within(tree).getAllByRole("treeitem");
    expect(items[0]?.getAttribute("aria-label")).toBe("Uncommitted changes: 1 staged · 1 unstaged · 1 untracked");
    expect(items[1]?.getAttribute("aria-label")).toContain("Merge feature");
    expect(items[1]?.getAttribute("aria-label")).toContain("merge commit");
    expect(items[1]?.getAttribute("aria-label")).toContain("branch main");
  });

  it("unfolds the loose end into the review stream with each file once", async () => {
    renderWithClient(<ThreadView repositoryId={1} />);
    const tree: HTMLElement = await screen.findByRole("tree", { name: "Thread" });
    tree.focus();
    fireEvent.keyDown(tree, { key: "Enter" });
    const fold: HTMLElement = await screen.findByRole("group", { name: "Uncommitted changes" });
    const stream: HTMLElement = within(fold).getByRole("tree", { name: "Changed files" });
    expect(within(stream).getAllByRole("treeitem", { name: /src\/lib\.rs/ })).toHaveLength(1);
    expect(within(stream).getByRole("treeitem", { name: "src/lib.rs, Modified, partially staged" })).toBeTruthy();
    // Small change sets start expanded: both sections of the partly staged file are shown.
    expect(await within(fold).findByText("@@ -1 +1 @@ staged src/lib.rs")).toBeTruthy();
    expect(within(fold).getByText("@@ -1 +1 @@ unstaged src/lib.rs")).toBeTruthy();
    // The first "Stage hunk" belongs to src/lib.rs, listed before the untracked file.
    await userEvent.click(within(fold).getAllByRole("button", { name: "Stage hunk" })[0] as HTMLElement);
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("apply_hunk", expect.objectContaining({ path: "src/lib.rs", action: "stage", hunkHeader: "@@ -1 +1 @@ unstaged src/lib.rs", contextLines: 3 })),
    );
  });

  it("selects a range of lines with Shift-click and keeps it across diff layouts", async () => {
    useWorkspace.setState({ unfolded: LOOSE_END });
    renderWithClient(<ThreadView repositoryId={1} />);
    const fold: HTMLElement = await screen.findByRole("group", { name: "Uncommitted changes" });
    await within(fold).findByText("@@ -1 +1 @@ unstaged src/lib.rs");
    // Lines of the not-staged diff follow the two lines of the staged one.
    const lines = (): HTMLElement[] => [...fold.querySelectorAll<HTMLElement>("div[aria-selected]:not([role])")];
    fireEvent.click(lines()[2] as HTMLElement);
    fireEvent.click(lines()[3] as HTMLElement, { shiftKey: true });
    expect(within(fold).getByRole("button", { name: "Stage 2 lines" })).toBeTruthy();
    await userEvent.click(within(fold).getByRole("radio", { name: "Split" }));
    expect(within(fold).getByRole("button", { name: "Stage 2 lines" })).toBeTruthy();
  });

  it("still shows the side of a partly staged file that loaded when the other fails", async () => {
    stagedDiffError = { kind: "internal", message: "index is locked" };
    useWorkspace.setState({ unfolded: LOOSE_END });
    renderWithClient(<ThreadView repositoryId={1} />);
    const fold: HTMLElement = await screen.findByRole("group", { name: "Uncommitted changes" });
    expect(await within(fold).findByText("@@ -1 +1 @@ unstaged src/lib.rs", undefined, { timeout: 5000 })).toBeTruthy();
    expect(within(fold).getByText(/Could not read the other side of the diff: index is locked/)).toBeTruthy();
  });

  it("leaves the description field on Escape without folding the loose end", async () => {
    useWorkspace.setState({ unfolded: LOOSE_END });
    renderWithClient(<ThreadView repositoryId={1} />);
    const description: HTMLElement = await screen.findByPlaceholderText("Description (optional)");
    description.focus();
    fireEvent.keyDown(description, { key: "Escape" });
    expect(useWorkspace.getState().unfolded).toBe(LOOSE_END);
    expect(document.activeElement).toBe(screen.getByRole("tree", { name: "Thread" }));
  });

  it("shows how many lines the staged changes add and remove", async () => {
    useWorkspace.setState({ unfolded: LOOSE_END });
    renderWithClient(<ThreadView repositoryId={1} />);
    expect(await screen.findByLabelText("1 lines added, 1 removed in the staged changes")).toBeTruthy();
  });

  it("commits from the loose end's own row, with the description from its fold", async () => {
    useWorkspace.setState({ unfolded: LOOSE_END });
    renderWithClient(<ThreadView repositoryId={1} />);
    const summary: HTMLElement = await screen.findByRole("textbox", { name: "Summary of the next commit" });
    await userEvent.type(summary, "Change x");
    await userEvent.type(screen.getByPlaceholderText("Description (optional)"), "Because y.");
    summary.focus();
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("create_commit", { id: 1, message: "Change x\n\nBecause y.", amend: false }));
    expect(await screen.findByText(`committed ${OID("ff66").slice(0, 7)}`)).toBeTruthy();
  });

  it("lets the user set their Git name and email in the app when identity is missing", async () => {
    commitContextOverride = {
      authorName: null,
      authorEmail: null,
      signing: "off",
      head: { oid: OID("aa11"), summary: "Merge feature", message: "Merge feature\n", onUpstream: null },
      inProgress: "none",
    };
    useWorkspace.setState({ unfolded: LOOSE_END });
    renderWithClient(<ThreadView repositoryId={1} />);

    const saveButton = await screen.findByRole("button", { name: "Save identity" });
    expect((saveButton as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(screen.getByLabelText("Your name"), "Ada Lovelace");
    await userEvent.type(screen.getByLabelText("Email"), "ada@example.test");
    expect((saveButton as HTMLButtonElement).disabled).toBe(false);

    await userEvent.click(saveButton);
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("set_commit_identity", {
        id: 1,
        name: "Ada Lovelace",
        email: "ada@example.test",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save identity" })).toBeNull());
    expect(await screen.findByText(/Ada Lovelace <ada@example\.test>/)).toBeTruthy();
  });

  it("unfolds a commit in place and walks to its parent", async () => {
    renderWithClient(<ThreadView repositoryId={1} />);
    await userEvent.click(await screen.findByRole("treeitem", { name: /^Add feature/ }));
    const fold: HTMLElement = await screen.findByRole("group", { name: `Commit ${OID("cc33").slice(0, 7)} unfolded` });
    expect(await within(fold).findByText("Why it changed.")).toBeTruthy();
    await userEvent.click(within(fold).getByRole("button", { name: OID("dd44").slice(0, 7) }));
    await waitFor(() => expect(useWorkspace.getState().focus).toBe(commitNode(OID("dd44"))));
  });

  it("continues graph lanes smoothly as SVG lines inside unfolded commit and review folds", async () => {
    useWorkspace.setState({ unfolded: commitNode(OID("cc33")) });
    renderWithClient(<ThreadView repositoryId={1} />);
    const fold: HTMLElement = await screen.findByRole("group", { name: `Commit ${OID("cc33").slice(0, 7)} unfolded` });
    const laneSvg = fold.querySelector("svg[data-fold-lanes]");
    expect(laneSvg).not.toBeNull();
    // Same SVG coordinate space and continuous lanes across the fold.
    const lines = [...laneSvg!.querySelectorAll("line")];
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const line of lines) {
      expect(line.getAttribute("y1")).toBe("0");
      expect(line.getAttribute("y2")).toBe("100%");
    }
    const contentDiv = fold.querySelector("[style*='padding-left']");
    expect(contentDiv?.getAttribute("style")).toContain("padding-left: 72px");
  });

  it("opens the next commit fresh instead of reusing the previous fold's state", async () => {
    renderWithClient(<ThreadView repositoryId={1} />);
    await userEvent.click(await screen.findByRole("treeitem", { name: /^Add feature/ }));
    const first: HTMLElement = await screen.findByRole("group", { name: `Commit ${OID("cc33").slice(0, 7)} unfolded` });
    await within(first).findByText("Why it changed.");
    await userEvent.click(within(first).getByTitle("src/lib.rs"));
    expect(within(first).getByTitle("src/lib.rs").getAttribute("aria-expanded")).toBe("true");
    await userEvent.click(screen.getByRole("treeitem", { name: /^Fix main/ }));
    const second: HTMLElement = await screen.findByRole("group", { name: `Commit ${OID("bb22").slice(0, 7)} unfolded` });
    await within(second).findByText("Why it changed.");
    expect(within(second).getByTitle("src/lib.rs").getAttribute("aria-expanded")).toBe("false");
  });

  it("moves along the thread with the keyboard and folds with Escape", async () => {
    renderWithClient(<ThreadView repositoryId={1} />);
    const tree: HTMLElement = await screen.findByRole("tree", { name: "Thread" });
    await within(tree).findAllByRole("treeitem");
    tree.focus();
    fireEvent.keyDown(tree, { key: "ArrowDown" });
    expect(useWorkspace.getState().focus).toBe(commitNode(OID("aa11")));
    fireEvent.keyDown(tree, { key: "Enter" });
    expect(useWorkspace.getState().unfolded).toBe(commitNode(OID("aa11")));
    fireEvent.keyDown(tree, { key: "Escape" });
    expect(useWorkspace.getState().unfolded).toBeNull();
  });

  it("searches through the backend and drops the lines for non-connected matches", async () => {
    useUi.setState({ search: "feature" });
    renderWithClient(<ThreadView repositoryId={1} />);
    expect(await screen.findByText(/match “feature”/)).toBeTruthy();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("log_page", expect.objectContaining({ search: { text: "feature", field: "message" } })));
    const tree: HTMLElement = screen.getByRole("tree");
    await waitFor(() => expect(within(tree).getAllByRole("treeitem")).toHaveLength(3));
    expect(tree.querySelectorAll("svg[data-graph-cell]")).toHaveLength(0);
  });
});

describe("the map", () => {
  beforeEach(() => usePreferences.setState({ zoom: "map" }));

  it("shows only heads, forks and merges", async () => {
    renderWithClient(<ThreadView repositoryId={1} />);
    const tree: HTMLElement = await screen.findByRole("tree", { name: "Branch map" });
    await waitFor(() => expect(within(tree).getAllByRole("treeitem")).toHaveLength(4));
    // The plain commits "Fix main" and "Middle of main" are folded into edges.
    expect(within(tree).queryByRole("treeitem", { name: /^Fix main/ })).toBeNull();
    expect(within(tree).getByRole("treeitem", { name: /^Add feature/ })).toBeTruthy();
  });

  it("switches and merges from a branch head", async () => {
    useWorkspace.setState({ unfolded: mapNode(OID("cc33")) });
    renderWithClient(<ThreadView repositoryId={1} />);
    const fold: HTMLElement = await screen.findByRole("group", { name: `Commit ${OID("cc33").slice(0, 7)} unfolded` });
    await userEvent.click(within(fold).getByRole("button", { name: "Merge into main" }));
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Merge feature into main?" })).getByRole("button", { name: "Merge" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("merge_branch", { id: 1, source: "feature", strategy: "default" }));
    expect(await within(fold).findByText(/Fast-forwarded/)).toBeTruthy();
  });

  it("keeps a commit open when switching to the thread", async () => {
    useWorkspace.setState({ unfolded: mapNode(OID("cc33")), focus: mapNode(OID("cc33")) });
    renderWithClient(<ThreadView repositoryId={1} />);
    await screen.findByRole("group", { name: `Commit ${OID("cc33").slice(0, 7)} unfolded` });
    act(() => usePreferences.getState().setZoom("thread"));
    await waitFor(() => expect(useWorkspace.getState().unfolded).toBe(commitNode(OID("cc33"))));
    expect(useWorkspace.getState().focus).toBe(commitNode(OID("cc33")));
    expect(await screen.findByText("Why it changed.")).toBeTruthy();
  });

  it("lists the files a switch would overwrite and changes nothing", async () => {
    branchError = { kind: "would_overwrite_changes", message: "would be overwritten", details: { exitCode: 1, paths: ["src/lib.rs"] } };
    useWorkspace.setState({ unfolded: mapNode(OID("cc33")) });
    renderWithClient(<ThreadView repositoryId={1} />);
    const fold: HTMLElement = await screen.findByRole("group", { name: /unfolded/ });
    await userEvent.click(within(fold).getByRole("button", { name: "Switch" }));
    // The working tree is dirty, so switching asks first.
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Switch" }));
    const alert: HTMLElement = await within(fold).findByRole("alert");
    expect(alert.textContent).toContain("Nothing changed");
    expect(alert.textContent).toContain("src/lib.rs");
  });

  it("offers a confirmed force delete when a branch is not fully merged", async () => {
    branchError = { kind: "branch_not_fully_merged", message: "not fully merged" };
    useWorkspace.setState({ unfolded: mapNode(OID("cc33")) });
    renderWithClient(<ThreadView repositoryId={1} />);
    const fold: HTMLElement = await screen.findByRole("group", { name: /unfolded/ });
    await userEvent.click(within(fold).getByRole("button", { name: "Delete…" }));
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete branch" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("delete_branch", { id: 1, name: "feature", force: false }));
    branchError = null;
    await userEvent.click(await within(fold).findByRole("button", { name: "Delete anyway…" }));
    await userEvent.click(within(await screen.findByRole("dialog", { name: /unmerged commits/ })).getByRole("button", { name: "Delete anyway" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("delete_branch", { id: 1, name: "feature", force: true }));
  });

  it("warns about uncommitted changes before checking out a remote branch", async () => {
    refsOverride = {
      head: { kind: "branch", name: "main" },
      refs: [
        ...refs.refs,
        ref("refs/remotes/origin/topic", "origin/topic", "remote", OID("cc33")),
      ],
    };
    useWorkspace.setState({ unfolded: mapNode(OID("cc33")) });
    renderWithClient(<ThreadView repositoryId={1} />);
    const fold: HTMLElement = await screen.findByRole("group", { name: /unfolded/ });
    await userEvent.click(within(fold).getByRole("button", { name: "Check out as a local branch" }));
    const dialog: HTMLElement = await screen.findByRole("dialog", { name: "Switch to origin/topic?" });
    expect(dialog.textContent).toContain("You have uncommitted changes");
    await userEvent.click(within(dialog).getByRole("button", { name: "Switch" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("checkout_branch", { id: 1, name: "origin/topic", mode: "keep_changes" }),
    );
  });

  it("offers switching to the existing local branch or choosing a new name when checking out a remote branch", async () => {
    refsOverride = {
      head: { kind: "branch", name: "main" },
      refs: [
        ...refs.refs,
        ref("refs/remotes/origin/feature", "origin/feature", "remote", OID("cc33")),
      ],
    };
    useWorkspace.setState({ unfolded: mapNode(OID("cc33")) });
    renderWithClient(<ThreadView repositoryId={1} />);
    const fold: HTMLElement = await screen.findByRole("group", { name: /unfolded/ });
    await userEvent.click(within(fold).getByRole("button", { name: "Check out as a local branch" }));

    const alert: HTMLElement = await within(fold).findByRole("alert");
    expect(alert.textContent).toContain("A local branch named feature already exists");
    await userEvent.click(within(alert).getByRole("button", { name: "Switch to your existing branch instead" }));
    const dialog: HTMLElement = await screen.findByRole("dialog", { name: "Switch to feature?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Switch" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("checkout_branch", { id: 1, name: "feature", mode: "keep_changes" }),
    );

    await userEvent.click(within(fold).getByRole("button", { name: "Check out as a local branch" }));
    const retryAlert: HTMLElement = await within(fold).findByRole("alert");
    await userEvent.type(within(retryAlert).getByLabelText("New local branch name"), "feature-copy");
    await userEvent.click(within(retryAlert).getByRole("button", { name: "Create and switch" }));
    const createDialog: HTMLElement = await screen.findByRole("dialog", { name: "Create and switch to feature-copy?" });
    await userEvent.click(within(createDialog).getByRole("button", { name: "Create and switch" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("create_branch", {
        id: 1,
        name: "feature-copy",
        startPoint: "origin/feature",
        checkout: true,
      }),
    );
  });

  it("recovers from a backend branch_exists error on remote branch checkout", async () => {
    files = [];
    refsOverride = {
      head: { kind: "branch", name: "main" },
      refs: [
        ref("refs/heads/main", "main", "local", OID("aa11")),
        ref("refs/remotes/origin/topic", "origin/topic", "remote", OID("cc33")),
      ],
    };
    branchError = { kind: "branch_exists", message: "A branch named 'topic' already exists." };
    useWorkspace.setState({ unfolded: mapNode(OID("cc33")) });
    renderWithClient(<ThreadView repositoryId={1} />);
    const fold: HTMLElement = await screen.findByRole("group", { name: /unfolded/ });
    await userEvent.click(within(fold).getByRole("button", { name: "Check out as a local branch" }));

    const alert: HTMLElement = await within(fold).findByRole("alert");
    expect(alert.textContent).toContain("A local branch named topic already exists");
    branchError = null;
    await userEvent.click(within(alert).getByRole("button", { name: "Switch to your existing branch instead" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("checkout_branch", { id: 1, name: "topic", mode: "keep_changes" }),
    );
  });
});
