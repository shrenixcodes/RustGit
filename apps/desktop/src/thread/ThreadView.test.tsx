import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CommitContext, CommitDetails, FileDiff, FileStatus, LogCommit, RefList, StatusSnapshot } from "../services/types";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));

const { ThreadView } = await import("./ThreadView");
const { GitActions } = await import("../features/branches/GitActions");
const { NoticeRegion } = await import("../app/NoticeRegion");
const { useKeyboardHome } = await import("../app/useKeyboardHome");
const { renderWithClient } = await import("../test/renderWithClient");
const { useWorkspace, LOOSE_END, commitNode, mapNode } = await import("../stores/workspace");
const { usePreferences } = await import("../stores/preferences");
const { useUi } = await import("../stores/ui");
const { useGitAction } = await import("../stores/gitAction");
const { useNotices } = await import("../stores/notices");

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
    hunks: [{ id: `${side} ${path}`, header: `@@ -1 +1 @@ ${side} ${path}`, oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: [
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
let inProgress: StatusSnapshot["inProgress"];
/** Files of every commit, and why it was made. */
let committed: string[];
let why: string;

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1440;
  usePreferences.setState({ zoom: "thread", personality: "quiet", graph: "atlas" });
  useUi.setState({ search: "", commitDrafts: {}, reviewLayout: "unified", reviewIgnoreWhitespace: false });
  useWorkspace.setState({ activeRepositoryId: 1, activeRepositoryPath: "D:/x", focus: LOOSE_END, unfolded: null, selectedChange: null });
  files = [file("src/lib.rs", "modified", "modified"), file("notes.md", null, "untracked")];
  branchError = null;
  stagedDiffError = null;
  commitContextOverride = null;
  refsOverride = null;
  inProgress = "none";
  committed = ["src/lib.rs"];
  why = "Why it changed.";
  useGitAction.setState({ action: null });
  useNotices.setState({ notice: null });
  let context: CommitContext = { authorName: "Ada", authorEmail: "ada@example.invalid", signing: "off", head: { oid: OID("aa11"), summary: "Merge feature", message: "Merge feature\n", onUpstream: null }, inProgress: "none" };
  invokeMock.mockImplementation(async (command: string, args: Record<string, unknown>) => {
    const status: StatusSnapshot = { branch: { head: "main", oid: OID("aa11"), upstream: null, ahead: 0, behind: 0 }, files, inProgress };
    switch (command) {
      case "repository_status":
      case "stage_paths":
      case "unstage_paths":
      case "apply_hunk":
        return status;
      case "list_refs":
        return refsOverride ?? refs;
      case "list_remotes":
        return [{ name: "origin", fetchUrl: "https://example.invalid/repo.git", pushUrl: null }];
      case "list_repositories":
        return [];
      case "log_page":
        if (args.search !== null) {
          const { words } = args.search as { words: string[] };
          return { commits: history.filter((c) => words.every((word) => c.summary.toLowerCase().includes(word.toLowerCase()))), hasMore: false };
        }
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
        const details: CommitDetails = { oid: String(args.oid), parents: found?.parents ?? [], authorName: "Ada", authorEmail: "ada@example.invalid", authorTime: 1, committerName: "Ada", committerEmail: "ada@example.invalid", committerTime: 1, message: `${found?.summary ?? ""}\n\n${why}`, files: committed.map((path) => ({ path, originalPath: null, kind: "modified", additions: 1, deletions: 0 })) };
        return details;
      }
      case "create_stash":
        return status;
      case "checkout_branch":
      case "create_branch":
      case "delete_branch":
      case "merge_branch":
        if (branchError !== null) throw branchError;
        return command === "merge_branch"
          ? { outcome: "fast_forward", conflicted: [], reason: null, status }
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

function KeyboardHome() {
  useKeyboardHome();
  return null;
}

/** The thread with the dialogs, the messages and the rule for the keyboard that belong to the window. */
const renderThread = () =>
  renderWithClient(
    <>
      <KeyboardHome />
      <ThreadView repositoryId={1} />
      <GitActions repositoryId={1} />
      <NoticeRegion />
    </>,
  );

describe("the history", () => {
  it("returns to the first row even when it is already focused", async () => {
    renderWithClient(<ThreadView repositoryId={1} />);
    const tree = await screen.findByRole("tree", { name: "History" });
    tree.scrollTop = 600;
    fireEvent.scroll(tree);

    const button = screen.getByRole("button", { name: "Back to top" });
    expect(button.textContent).toBe("");
    await userEvent.click(button);

    expect(tree.scrollTop).toBe(0);
    expect(document.activeElement).toBe(tree);
    expect(useWorkspace.getState().focus).toBe(LOOSE_END);
    fireEvent.scroll(tree);
    expect(screen.queryByRole("button", { name: "Back to top" })).toBeNull();
  });

  it("returns to the first row from a focused commit", async () => {
    useWorkspace.setState({ focus: commitNode(OID("cc33")) });
    renderWithClient(<ThreadView repositoryId={1} />);
    const tree = await screen.findByRole("tree", { name: "History" });
    await waitFor(() => expect(within(tree).getAllByRole("treeitem").length).toBeGreaterThan(1));
    tree.scrollTop = 600;
    fireEvent.scroll(tree);
    await userEvent.click(screen.getByRole("button", { name: "Back to top" }));

    expect(tree.scrollTop).toBe(0);
    expect(useWorkspace.getState().focus).toBe(LOOSE_END);
    expect(document.activeElement).toBe(tree);
  });

  it("goes to the commits of a day, marks them, and closes what is open", async () => {
    useWorkspace.setState({ focus: LOOSE_END, unfolded: LOOSE_END });
    renderWithClient(<ThreadView repositoryId={1} />);
    const tree = await screen.findByRole("tree", { name: "History" });
    await waitFor(() => expect(within(tree).getAllByRole("treeitem").length).toBeGreaterThan(1));
    act(() => useUi.getState().revealDay(OID("cc33"), { start: 1_700_000_000, end: 1_700_000_001 }));
    await waitFor(() => expect(useWorkspace.getState()).toMatchObject({ focus: commitNode(OID("cc33")), unfolded: null }));
    expect(useUi.getState().reveal).toBeNull();
    expect(tree.scrollTop).toBeGreaterThan(0);
    const marked = (): number => tree.querySelectorAll(".bg-fill").length;
    expect(marked()).toBeGreaterThan(0);
    act(() => useWorkspace.getState().setFocus(LOOSE_END));
    await waitFor(() => expect(marked()).toBe(0));
  });

  it("starts with the next commit, then the ones that are made, newest first", async () => {
    renderWithClient(<ThreadView repositoryId={1} />);
    const tree: HTMLElement = await screen.findByRole("tree", { name: "History" });
    await waitFor(() => expect(within(tree).getAllByRole("treeitem")).toHaveLength(6));
    const items: HTMLElement[] = within(tree).getAllByRole("treeitem");
    expect(items[0]?.getAttribute("aria-label")).toBe("Uncommitted changes: 1 staged, 1 unstaged, 1 untracked");
    expect(items[1]?.getAttribute("aria-label")).toContain("Merge feature");
    expect(items[1]?.getAttribute("aria-label")).toContain("merge commit");
    expect(items[1]?.getAttribute("aria-label")).toContain("branch main");
  });

  it("opens the uncommitted changes with each file once", async () => {
    renderWithClient(<ThreadView repositoryId={1} />);
    const tree: HTMLElement = await screen.findByRole("tree", { name: "History" });
    tree.focus();
    fireEvent.keyDown(tree, { key: "Enter" });
    const fold: HTMLElement = await screen.findByRole("region", { name: "Uncommitted changes" });
    const stream: HTMLElement = within(fold).getByRole("tree", { name: "Changed files" });
    expect(within(stream).getAllByRole("treeitem", { name: /^src\/lib\.rs/ })).toHaveLength(1);
    expect(within(stream).getByRole("treeitem", { name: "src/lib.rs, Modified, partially staged" })).toBeTruthy();
    // Small change sets start expanded: both sections of the partly staged file are shown.
    expect(await within(fold).findByText("staged src/lib.rs")).toBeTruthy();
    expect(within(fold).getByText("unstaged src/lib.rs")).toBeTruthy();
    await userEvent.click(within(fold).getByRole("button", { name: "Stage hunk, line 1 in src/lib.rs" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("apply_hunk", expect.objectContaining({ path: "src/lib.rs", action: "stage", hunkId: "unstaged src/lib.rs", contextLines: 3 })),
    );
  });

  it("selects a range of lines with Shift-click and keeps it across diff layouts", async () => {
    useWorkspace.setState({ unfolded: LOOSE_END });
    renderWithClient(<ThreadView repositoryId={1} />);
    const fold: HTMLElement = await screen.findByRole("region", { name: "Uncommitted changes" });
    await within(fold).findByText("unstaged src/lib.rs");
    // Lines of the not-staged diff follow the two lines of the staged one.
    const lines = (): HTMLElement[] => [...fold.querySelectorAll<HTMLElement>("[data-line]")];
    fireEvent.click(lines()[2] as HTMLElement);
    fireEvent.click(lines()[3] as HTMLElement, { shiftKey: true });
    expect(within(fold).getByRole("button", { name: "Stage 2 lines, line 1 in src/lib.rs" })).toBeTruthy();
    await userEvent.click(within(fold).getByRole("radio", { name: "Split" }));
    expect(within(fold).getByRole("button", { name: "Stage 2 lines, line 1 in src/lib.rs" })).toBeTruthy();
  });

  it("still shows the side of a partly staged file that loaded when the other fails", async () => {
    stagedDiffError = { kind: "internal", message: "index is locked" };
    useWorkspace.setState({ unfolded: LOOSE_END });
    renderWithClient(<ThreadView repositoryId={1} />);
    const fold: HTMLElement = await screen.findByRole("region", { name: "Uncommitted changes" });
    expect(await within(fold).findByText("unstaged src/lib.rs", undefined, { timeout: 5000 })).toBeTruthy();
    expect(within(fold).getByText(/Could not read the other side of the diff: index is locked/)).toBeTruthy();
  });

  it("goes from the message to the files on Escape, and leaves the changes open", async () => {
    useWorkspace.setState({ unfolded: LOOSE_END });
    renderWithClient(<ThreadView repositoryId={1} />);
    const description: HTMLElement = await screen.findByPlaceholderText("Description (optional)");
    description.focus();
    fireEvent.keyDown(description, { key: "Escape" });
    expect(useWorkspace.getState().unfolded).toBe(LOOSE_END);
    expect(document.activeElement).toBe(screen.getByRole("tree", { name: "Changed files" }));
  });

  it("shows how many lines the staged changes add and remove", async () => {
    useWorkspace.setState({ unfolded: LOOSE_END });
    renderWithClient(<ThreadView repositoryId={1} />);
    expect(await screen.findByLabelText("1 line added, 1 removed in the staged changes")).toBeTruthy();
  });

  it("commits what is written as the headline of the changes, with the description beside it", async () => {
    useWorkspace.setState({ unfolded: LOOSE_END });
    renderWithClient(<ThreadView repositoryId={1} />);
    const page = within(await screen.findByRole("region", { name: "Uncommitted changes" }));
    const summary: HTMLElement = page.getByRole("textbox", { name: "Summary of the next commit" });
    // Enter goes on to the description, and a summary stays one line.
    await userEvent.type(summary, "Change x{Enter}Because y.");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("create_commit", { id: 1, message: "Change x\n\nBecause y.", amend: false }));
    expect(await page.findByText(`committed ${OID("ff66").slice(0, 7)}`)).toBeTruthy();
  });

  it("commits from the first row, without anything open", async () => {
    renderWithClient(<ThreadView repositoryId={1} />);
    await userEvent.type(await screen.findByRole("textbox", { name: "Summary of the next commit" }), "Change x{Control>}{Enter}{/Control}");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("create_commit", { id: 1, message: "Change x", amend: false }));
    expect(useWorkspace.getState().unfolded).toBeNull();
  });

  describe("the key for the next commit", () => {
    const press = (): void => act(() => useUi.getState().pressCommit());

    it("commits when a message is there", async () => {
      renderWithClient(<ThreadView repositoryId={1} />);
      await userEvent.type(await screen.findByRole("textbox", { name: "Summary of the next commit" }), "Change x");
      press();
      await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("create_commit", { id: 1, message: "Change x", amend: false }));
    });

    it("shows the changes and where to write first, and says the second time what is missing", async () => {
      renderWithClient(<ThreadView repositoryId={1} />);
      await screen.findByRole("textbox", { name: "Summary of the next commit" });
      press();
      const page = within(await screen.findByRole("region", { name: "Uncommitted changes" }));
      await waitFor(() => expect(document.activeElement).toBe(page.getByRole("textbox", { name: "Summary of the next commit" })));
      expect(page.queryByRole("alert")).toBeNull();
      press();
      expect((await page.findByRole("alert")).textContent).toBe("Write what you changed.");
      expect(invokeMock).not.toHaveBeenCalledWith("create_commit", expect.anything());
    });

    it("asks before it stages everything", async () => {
      files = [file("notes.md", null, "untracked"), file("src/lib.rs", null, "modified")];
      renderWithClient(<ThreadView repositoryId={1} />);
      await userEvent.type(await screen.findByRole("textbox", { name: "Summary of the next commit" }), "Change x");
      press();
      expect(await screen.findByRole("dialog", { name: "Stage all 2 files and commit?" })).toBeTruthy();
    });

    it("leads to the conflicts while there are some", async () => {
      inProgress = "merging";
      files = [{ ...file("src/lib.rs", null, null), conflicted: true }];
      renderWithClient(<ThreadView repositoryId={1} />);
      await screen.findByRole("button", { name: "Resolve 1 conflict" });
      press();
      expect(await screen.findByRole("region", { name: "Uncommitted changes" })).toBeTruthy();
      expect(invokeMock).not.toHaveBeenCalledWith("create_commit", expect.anything());
    });
  });

  it("offers to replace the last commit, but not while a merge waits for its own", async () => {
    useWorkspace.setState({ unfolded: LOOSE_END });
    const { unmount } = renderWithClient(<ThreadView repositoryId={1} />);
    expect(await screen.findByRole("checkbox", { name: /^Amend last commit/ })).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Uncommitted changes" })).getByPlaceholderText("What did you change?")).toBeTruthy();
    unmount();

    // Everything is resolved, so the merge is finished with a commit, whether anything is staged or not.
    inProgress = "merging";
    files = [];
    renderWithClient(<ThreadView repositoryId={1} />);
    const summary: HTMLElement = await within(await screen.findByRole("region", { name: "Uncommitted changes" })).findByPlaceholderText("Your own message for the merge");
    expect(screen.queryByRole("checkbox", { name: /^Amend last commit/ })).toBeNull();
    await userEvent.type(summary, "Join both{Control>}{Enter}{/Control}");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("create_commit", { id: 1, message: "Join both", amend: false }));
  });

  it.each([
    ["closes the changes when the merge is over and nothing is left", [], null],
    ["keeps them open when something is left", ["notes.md"], LOOSE_END],
  ])("%s", async (_, left, expected) => {
    inProgress = "merging";
    useWorkspace.setState({ unfolded: LOOSE_END });
    const { client } = renderWithClient(<ThreadView repositoryId={1} />);
    // In the first row and in the page.
    expect(await screen.findAllByPlaceholderText("Your own message for the merge")).toHaveLength(2);
    inProgress = "none";
    files = left.map((path) => file(path, null, "untracked"));
    await act(() => client.invalidateQueries());
    await screen.findAllByPlaceholderText(left.length === 0 ? /^Nothing to commit/ : "What did you change?");
    expect(useWorkspace.getState().unfolded).toBe(expected);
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

  it("opens a commit and goes on to the one it follows", async () => {
    renderThread();
    await userEvent.click(await screen.findByRole("treeitem", { name: /^Add feature/ }));
    const fold: HTMLElement = await screen.findByRole("region", { name: `Commit ${OID("cc33").slice(0, 7)}` });
    expect(await within(fold).findByText("Why it changed.")).toBeTruthy();
    await userEvent.click(within(fold).getByRole("button", { name: OID("dd44").slice(0, 7) }));
    await waitFor(() => expect(useWorkspace.getState().focus).toBe(commitNode(OID("dd44"))));
    // The button that was pressed is gone with its page.
    await screen.findByRole("region", { name: `Commit ${OID("dd44").slice(0, 7)}` });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("tree", { name: "History" })));
  });

  it("closes the changes with Escape after the button in the first row has opened them", async () => {
    renderThread();
    await userEvent.click(await screen.findByRole("button", { name: "Review uncommitted changes" }));
    await screen.findByRole("region", { name: "Uncommitted changes" });
    // The page lies over the button, which cannot have the keyboard any more.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("tree", { name: "History" })));
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("region", { name: "Uncommitted changes" })).toBeNull();
  });

  it("comes back to the history, and the keyboard with it, after a commit that took everything", async () => {
    useWorkspace.setState({ unfolded: LOOSE_END });
    renderThread();
    const page = within(await screen.findByRole("region", { name: "Uncommitted changes" }));
    await userEvent.type(page.getByRole("textbox", { name: "Summary of the next commit" }), "Change x");
    files = [];
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(screen.queryByRole("region", { name: "Uncommitted changes" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("tree", { name: "History" })));
  });

  it("puts the scenery behind the whole history, and leaves it out for plain lines and for what a search found", async () => {
    renderWithClient(<ThreadView repositoryId={1} />);
    const tree: HTMLElement = await screen.findByRole("tree", { name: "History" });
    await within(tree).findByRole("treeitem", { name: /^Add feature/ });
    const scenes = (): NodeListOf<Element> => tree.querySelectorAll("[data-atlas-scene]");
    expect(scenes()).toHaveLength(1);
    expect(tree.querySelectorAll("[data-mark='station']").length).toBeGreaterThan(0);
    act(() => usePreferences.getState().setGraph("lines"));
    expect(scenes()).toHaveLength(0);
    expect(tree.querySelectorAll("circle").length).toBeGreaterThan(0);
    act(() => {
      usePreferences.getState().setGraph("atlas");
      useUi.getState().setSearch("feature");
    });
    await waitFor(() => expect(scenes()).toHaveLength(0));
  });

  it("keeps the lines beside an open commit, and begins its page where the text of the rows begins", async () => {
    useWorkspace.setState({ unfolded: commitNode(OID("cc33")) });
    renderWithClient(<ThreadView repositoryId={1} />);
    const page: HTMLElement = await screen.findByRole("region", { name: `Commit ${OID("cc33").slice(0, 7)}` });
    const tree: HTMLElement = screen.getByRole("tree", { name: "History" });
    expect(tree.querySelectorAll("svg[data-graph-cell]")).toHaveLength(history.length);
    // The highlight of a row begins 12 px before its text.
    const row: HTMLElement = within(tree).getByRole("treeitem", { name: /^Add feature/ });
    const text: number = Number.parseFloat((row.querySelector("div[style*='left']") as HTMLElement).style.left) + 12;
    expect(page.style.getPropertyValue("--rg-page-left")).toBe(`${text}px`);
  });

  it("shows another commit from its beginning instead of what was done with the one before", async () => {
    why = Array.from({ length: 30 }, (_, index) => `- reason ${index + 1}`).join("\n");
    renderWithClient(<ThreadView repositoryId={1} />);
    await userEvent.click(await screen.findByRole("treeitem", { name: /^Add feature/ }));
    const first = within(await screen.findByRole("region", { name: `Commit ${OID("cc33").slice(0, 7)}` }));
    await userEvent.click(await first.findByRole("button", { name: "Show the whole text", expanded: false }));
    expect(first.getByRole("button", { name: "Show less", expanded: true })).toBeTruthy();
    await userEvent.click(screen.getByRole("treeitem", { name: /^Fix main/ }));
    const second = within(await screen.findByRole("region", { name: `Commit ${OID("bb22").slice(0, 7)}` }));
    expect(await second.findByRole("button", { name: "Show the whole text", expanded: false })).toBeTruthy();
  });

  it("closes an open commit with its key and gives the keyboard back to the history", async () => {
    renderWithClient(<ThreadView repositoryId={1} />);
    await userEvent.click(await screen.findByRole("treeitem", { name: /^Add feature/ }));
    await userEvent.click(within(await screen.findByRole("region", { name: `Commit ${OID("cc33").slice(0, 7)}` })).getByRole("button", { name: "Close" }));
    expect(useWorkspace.getState()).toMatchObject({ unfolded: null, focus: commitNode(OID("cc33")) });
    expect(document.activeElement).toBe(screen.getByRole("tree", { name: "History" }));
  });

  it("goes from one open commit to the next with the arrows, and into its files with Enter", async () => {
    useWorkspace.setState({ unfolded: commitNode(OID("aa11")), focus: commitNode(OID("aa11")) });
    renderWithClient(<ThreadView repositoryId={1} />);
    const tree: HTMLElement = await screen.findByRole("tree", { name: "History" });
    await screen.findByRole("region", { name: `Commit ${OID("aa11").slice(0, 7)}` });
    tree.focus();
    fireEvent.keyDown(tree, { key: "ArrowDown" });
    const page: HTMLElement = await screen.findByRole("region", { name: `Commit ${OID("cc33").slice(0, 7)}` });
    // Somebody who passes by does not wait for Git, but who stays does.
    const index: HTMLElement = await within(page).findByRole("listbox", { name: "Changed files" });
    fireEvent.keyDown(tree, { key: "Enter" });
    expect(document.activeElement).toBe(index);
    fireEvent.keyDown(index, { key: "Escape" });
    expect(useWorkspace.getState().unfolded).toBeNull();
  });

  it("moves along the history with the keyboard and closes with Escape", async () => {
    renderWithClient(<ThreadView repositoryId={1} />);
    const tree: HTMLElement = await screen.findByRole("tree", { name: "History" });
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
    expect(await screen.findByText("2 commits found")).toBeTruthy();
    expect(invokeMock).toHaveBeenCalledWith("log_page", expect.objectContaining({ search: { words: ["feature"], author: null } }));
    const tree: HTMLElement = screen.getByRole("tree");
    // Only commits: the next one is not among them.
    await waitFor(() => expect(within(tree).getAllByRole("treeitem")).toHaveLength(2));
    expect(tree.querySelectorAll("svg[data-graph-cell]")).toHaveLength(0);
    // The first one that was found is the first one to go to.
    fireEvent.keyDown(tree, { key: "ArrowDown" });
    expect(useWorkspace.getState().focus).toBe(commitNode(OID("aa11")));
  });

  it("closes the changes for what a search finds, and brings the message field back when it is asked for", async () => {
    useWorkspace.setState({ unfolded: LOOSE_END });
    renderWithClient(<ThreadView repositoryId={1} />);
    await screen.findByRole("region", { name: "Uncommitted changes" });
    act(() => useUi.getState().setSearch("feature"));
    await screen.findByText("2 commits found");
    expect(screen.queryByRole("region", { name: "Uncommitted changes" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Summary of the next commit" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("tree", { name: "History" }), { key: "c" });
    const summary: HTMLElement = await screen.findByRole("textbox", { name: "Summary of the next commit" });
    await waitFor(() => expect(document.activeElement).toBe(summary));
    expect(useUi.getState().search).toBe("");
  });
});

describe("the map", () => {
  beforeEach(() => usePreferences.setState({ zoom: "map" }));

  /** The button "Switch" beside one of the branches at an opened place. */
  const switchOf = (fold: HTMLElement, name: string): HTMLElement =>
    within(within(fold).getByText(name).closest("li") as HTMLElement).getByRole("button", { name: "Switch" });

  it("shows only heads, forks and merges", async () => {
    renderWithClient(<ThreadView repositoryId={1} />);
    const tree: HTMLElement = await screen.findByRole("tree", { name: "Map" });
    await waitFor(() => expect(within(tree).getAllByRole("treeitem")).toHaveLength(4));
    // The plain commits "Fix main" and "Middle of main" are only parts of the lines.
    expect(within(tree).queryByRole("treeitem", { name: /^Fix main/ })).toBeNull();
    expect(within(tree).getByRole("treeitem", { name: /^Add feature/ })).toBeTruthy();
  });

  it("merges from a branch head and says what came of it", async () => {
    useWorkspace.setState({ unfolded: mapNode(OID("cc33")) });
    renderThread();
    const fold: HTMLElement = await screen.findByRole("region", { name: `Commit ${OID("cc33").slice(0, 7)}` });
    await userEvent.click(within(fold).getByRole("button", { name: "Merge into main…" }));
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Merge feature into main?" })).getByRole("button", { name: "Merge" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("merge_branch", { id: 1, source: "feature", strategy: "default" }));
    expect(await screen.findByText("Moved main forward to feature.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps a commit open when switching to the history", async () => {
    useWorkspace.setState({ unfolded: mapNode(OID("cc33")), focus: mapNode(OID("cc33")) });
    renderWithClient(<ThreadView repositoryId={1} />);
    await screen.findByRole("region", { name: `Commit ${OID("cc33").slice(0, 7)}` });
    act(() => usePreferences.getState().setZoom("thread"));
    await waitFor(() => expect(useWorkspace.getState().unfolded).toBe(commitNode(OID("cc33"))));
    expect(useWorkspace.getState().focus).toBe(commitNode(OID("cc33")));
    expect(await screen.findByText("Why it changed.")).toBeTruthy();
  });

  it("lists the files a switch would overwrite and changes nothing", async () => {
    branchError = { kind: "would_overwrite_changes", message: "would be overwritten", details: { exitCode: 1, paths: ["src/lib.rs"] } };
    useWorkspace.setState({ unfolded: mapNode(OID("cc33")) });
    renderThread();
    const fold: HTMLElement = await screen.findByRole("region", { name: /^Commit / });
    await userEvent.click(within(fold).getByRole("button", { name: "Switch" }));
    // The working tree is dirty, so switching asks first.
    const dialog: HTMLElement = await screen.findByRole("dialog", { name: "Switch to feature?" });
    expect(dialog.textContent).toContain("You have 2 changed files on main.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Switch" }));
    const alert: HTMLElement = await within(dialog).findByRole("alert");
    expect(alert.textContent).toContain("Nothing has changed: feature has other versions of these files.");
    expect(alert.textContent).toContain("src/lib.rs");
    // What is left is to put them aside first.
    expect((within(dialog).getByRole("radio", { name: /Take them along/ }) as HTMLInputElement).disabled).toBe(true);
    branchError = null;
    await userEvent.click(within(dialog).getByRole("button", { name: "Stash and switch" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("create_stash", expect.objectContaining({ message: "Changes on main", includeUntracked: true })));
    expect(await screen.findByText("Switched to feature. Your changes are in a stash.")).toBeTruthy();
  });

  it("offers a confirmed force delete when a branch is not fully merged", async () => {
    branchError = { kind: "branch_not_fully_merged", message: "not fully merged" };
    useWorkspace.setState({ unfolded: mapNode(OID("cc33")) });
    renderThread();
    const fold: HTMLElement = await screen.findByRole("region", { name: /^Commit / });
    await userEvent.click(within(fold).getByRole("button", { name: "More for feature" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Delete…" }));
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Delete the branch feature?" })).getByRole("button", { name: "Delete branch" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("delete_branch", { id: 1, name: "feature", force: false }));
    branchError = null;
    const again: HTMLElement = await screen.findByRole("dialog", { name: "Delete feature anyway?" });
    expect(again.textContent).toContain("It has commits that are not in main.");
    await userEvent.click(within(again).getByRole("button", { name: "Delete anyway" }));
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
    renderThread();
    const fold: HTMLElement = await screen.findByRole("region", { name: /^Commit / });
    await userEvent.click(switchOf(fold, "origin/topic"));
    const dialog: HTMLElement = await screen.findByRole("dialog", { name: "Switch to topic?" });
    expect(dialog.textContent).toContain("You have 2 changed files on main.");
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
    renderThread();
    const fold: HTMLElement = await screen.findByRole("region", { name: /^Commit / });
    await userEvent.click(switchOf(fold, "origin/feature"));
    const dialog: HTMLElement = await screen.findByRole("dialog", { name: "You already have a branch named feature" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Switch to feature" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("checkout_branch", { id: 1, name: "feature", mode: "keep_changes" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await userEvent.click(switchOf(fold, "origin/feature"));
    const again: HTMLElement = await screen.findByRole("dialog", { name: "You already have a branch named feature" });
    await userEvent.type(within(again).getByRole("textbox", { name: "Name of the new branch" }), "feature copy");
    await userEvent.click(within(again).getByRole("button", { name: "Create and switch" }));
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
    renderThread();
    const fold: HTMLElement = await screen.findByRole("region", { name: /^Commit / });
    // Nothing is at stake, so it is tried at once.
    await userEvent.click(switchOf(fold, "origin/topic"));
    const dialog: HTMLElement = await screen.findByRole("dialog", { name: "You already have a branch named topic" });
    branchError = null;
    await userEvent.click(within(dialog).getByRole("button", { name: "Switch to topic" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("checkout_branch", { id: 1, name: "topic", mode: "keep_changes" }),
    );
  });
});
