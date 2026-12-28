import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import type { DiffHunk, FileDiff, FileStatus, StatusSnapshot } from "../services/types";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));

const { ThreadView } = await import("./ThreadView");
const { createQueryClient, refreshPaths } = await import("../services/queries");
const { useWorkspace, LOOSE_END } = await import("../stores/workspace");
const { usePreferences } = await import("../stores/preferences");
const { useUi } = await import("../stores/ui");

// Test fixtures only; production data comes from the backend.
function changed(path: string, extra: Partial<FileStatus> = {}): FileStatus {
  return { path, originalPath: null, staged: null, unstaged: "modified", conflicted: false, ...extra };
}
function hunk(id: string, line: number): DiffHunk {
  return {
    id,
    header: `@@ -${line} +${line} @@ ${id}`,
    oldStart: line,
    oldLines: 1,
    newStart: line,
    newLines: 1,
    lines: [
      { kind: "delete", content: `old ${id}`, oldLine: line, newLine: null, noNewlineAtEnd: false },
      { kind: "add", content: `new ${id}`, oldLine: null, newLine: line, noNewlineAtEnd: false },
    ],
  };
}

let files: FileStatus[];
/** Hunks per `path side`. */
let hunks: Record<string, DiffHunk[]>;
let client: QueryClient;

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1440;
  usePreferences.setState({ zoom: "thread", personality: "quiet" });
  useUi.setState({ search: "", commitDrafts: {}, conflictDrafts: {}, reviewLayout: "unified", reviewIgnoreWhitespace: false });
  useWorkspace.setState({ activeRepositoryId: 1, activeRepositoryPath: "D:/x", focus: LOOSE_END, unfolded: LOOSE_END, selectedChange: null });
  files = [changed("a.txt"), changed("b.txt")];
  hunks = { "a.txt unstaged": [hunk("a1", 10), hunk("a2", 60), hunk("a3", 90)], "b.txt unstaged": [hunk("b1", 5)] };
  invokeMock.mockImplementation(async (command: string, args: Record<string, unknown>) => {
    const status: StatusSnapshot = { branch: { head: "main", oid: "a".repeat(40), upstream: null, ahead: 0, behind: 0 }, files, inProgress: "none" };
    switch (command) {
      case "file_diff": {
        const found: DiffHunk[] = hunks[`${String(args.path)} ${String(args.side)}`] ?? [];
        const diff: FileDiff = {
          path: String(args.path),
          originalPath: args.originalPath as string | null,
          side: args.side as FileDiff["side"],
          status: args.originalPath === null ? "modified" : "renamed",
          binary: false,
          tooLarge: false,
          added: found.length,
          deleted: found.length,
          hunks: found,
        };
        return diff;
      }
      case "apply_hunk": {
        // The hunk moves from one section to the other.
        const key = `${String(args.path)} ${String(args.side)}`;
        const moved: DiffHunk | undefined = hunks[key]?.find((candidate) => candidate.id === args.hunkId);
        hunks = { ...hunks, [key]: (hunks[key] ?? []).filter((candidate) => candidate !== moved) };
        if (args.action === "stage" && moved !== undefined) {
          const staged = `${String(args.path)} staged`;
          hunks[staged] = [...(hunks[staged] ?? []), { ...moved, id: `${moved.id} staged` }];
          files = files.map((file) => (file.path === args.path ? { ...file, staged: "modified" } : file));
        }
        return { ...status, files };
      }
      case "repository_status":
      case "stage_paths":
      case "unstage_paths":
        return status;
      case "list_refs":
        return { head: { kind: "branch", name: "main" }, refs: [] };
      case "log_page":
        return { commits: [], hasMore: false };
      case "change_totals":
        return { files: [], added: 0, deleted: 0 };
      case "commit_context":
        return { authorName: "Ada", authorEmail: "a@x", signing: "off", head: null, inProgress: "none" };
      default:
        throw { kind: "internal", message: command };
    }
  });
});

afterEach(() => {
  cleanup();
  invokeMock.mockReset();
});

/** Opens the changes and waits for a hunk, named by where it is. */
async function openReview(ready: string = "Line 10, not staged"): Promise<{ fold: HTMLElement; list: HTMLElement }> {
  client = createQueryClient();
  render(
    <QueryClientProvider client={client}>
      <ThreadView repositoryId={1} />
    </QueryClientProvider>,
  );
  const fold: HTMLElement = await screen.findByRole("region", { name: "Uncommitted changes" });
  await within(fold).findByRole("treeitem", { name: ready });
  return { fold, list: within(fold).getByRole("tree", { name: "Changed files" }) };
}

/** What the keyboard is on. */
const current = (list: HTMLElement): string => {
  const element: HTMLElement | null = document.getElementById(list.getAttribute("aria-activedescendant") ?? "");
  return element?.getAttribute("aria-label") ?? element?.textContent ?? "";
};
const press = (list: HTMLElement, ...keys: string[]): void => keys.forEach((key) => void fireEvent.keyDown(list, key.startsWith("Shift+") ? { key: key.slice(6), shiftKey: true } : { key }));

const calls = (command: string): unknown[] => invokeMock.mock.calls.filter(([name]) => name === command).map(([, args]) => args);

describe("hunks", () => {
  it("keeps going with the next hunk below, not with one that was skipped", async () => {
    const { list } = await openReview();
    fireEvent.keyDown(list, { key: "n" });
    fireEvent.keyDown(list, { key: "n" });
    fireEvent.keyDown(list, { key: "s" });
    await waitFor(() => expect(calls("apply_hunk")).toHaveLength(1));
    await within(list).findByRole("button", { name: "Unstage hunk, line 60 in a.txt" });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    fireEvent.keyDown(list, { key: "s" });
    await waitFor(() => expect(calls("apply_hunk")).toHaveLength(2));
    expect(calls("apply_hunk")).toEqual([
      expect.objectContaining({ path: "a.txt", action: "stage", hunkId: "a2" }),
      expect.objectContaining({ path: "a.txt", action: "stage", hunkId: "a3" }),
    ]);
  });

  it("presses the button that has the keyboard, not the selected file", async () => {
    const { list } = await openReview();
    useWorkspace.setState({ selectedChange: { path: "a.txt", side: "unstaged" } });
    (await within(list).findByRole("button", { name: "Stage hunk, line 5 in b.txt" })).focus();
    await userEvent.keyboard(" ");
    await waitFor(() => expect(calls("apply_hunk")).toEqual([expect.objectContaining({ path: "b.txt", hunkId: "b1" })]));
    expect(calls("stage_paths")).toEqual([]);
  });

  it("withdraws the question about a hunk that was changed meanwhile", async () => {
    const { fold, list } = await openReview();
    await userEvent.click(within(list).getByRole("button", { name: "Discard hunk, line 60 in a.txt" }));
    await screen.findByRole("dialog", { name: "Discard this hunk?" });
    hunks = { ...hunks, "a.txt unstaged": [hunk("a1", 10), hunk("a2 with new work", 60), hunk("a3", 90)] };
    await act(async () => refreshPaths(client, 1, ["a.txt"]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(within(fold).getByRole("alert").textContent).toContain("The file changed since this diff was read");
    expect(calls("apply_hunk")).toEqual([]);
  });

  it("closes only the question on Escape", async () => {
    const { list } = await openReview();
    await userEvent.click(within(list).getByRole("button", { name: "Discard hunk, line 10 in a.txt" }));
    fireEvent.keyDown(await screen.findByRole("dialog"), { key: "Escape" });
    expect(useWorkspace.getState().unfolded).toBe(LOOSE_END);
  });
});

describe("a renamed file", () => {
  beforeEach(() => {
    files = [changed("new.txt", { originalPath: "old.txt", staged: "renamed", unstaged: null })];
    hunks = { "new.txt staged": [hunk("r1", 3)] };
  });

  it("is unstaged as a whole: the new name and the old one", async () => {
    const { list } = await openReview("Line 3, staged");
    await userEvent.click(within(list).getByRole("checkbox", { name: "Unstage new.txt" }));
    await waitFor(() => expect(calls("unstage_paths")).toEqual([{ id: 1, paths: ["new.txt", "old.txt"] }]));
    await waitFor(() => expect(client.isMutating() + client.isFetching()).toBe(0));
    fireEvent.keyDown(list, { key: "u" });
    await waitFor(() => expect(calls("unstage_paths")).toHaveLength(2));
    expect(calls("unstage_paths")[1]).toEqual({ id: 1, paths: ["new.txt", "old.txt"] });
  });

  it("names the old path for a hunk too", async () => {
    const { list } = await openReview("Line 3, staged");
    await userEvent.click(within(list).getByRole("button", { name: "Unstage hunk, line 3 in new.txt" }));
    await waitFor(() =>
      expect(calls("apply_hunk")).toEqual([expect.objectContaining({ path: "new.txt", originalPath: "old.txt", action: "unstage", hunkId: "r1" })]),
    );
  });
});

describe("the keyboard", () => {
  it("starts at the first file on screen when the list is reached with Tab", async () => {
    const { list } = await openReview();
    list.focus();
    expect(useWorkspace.getState().selectedChange).toEqual({ path: "a.txt", side: "unstaged" });
  });

  it("does not move the list on the first click in it", async () => {
    const { list } = await openReview();
    list.scrollTop = 120;
    await userEvent.click(within(list).getAllByText("new")[1] as HTMLElement);
    expect(list.scrollTop).toBe(120);
    // It is on the line that was clicked, not on the first file.
    expect(current(list)).toContain("new a2");
  });

  it("stays with the list after a click on a row's button", async () => {
    const { list } = await openReview();
    await userEvent.click(within(list).getByRole("checkbox", { name: "Stage a.txt" }));
    await waitFor(() => expect(calls("stage_paths")).toHaveLength(1));
    expect(document.activeElement).toBe(list);
  });

  it("goes into a file, a hunk and a line with Right, and back out with Left", async () => {
    const { list } = await openReview();
    act(() => list.focus());
    expect(current(list)).toMatch(/^a\.txt, Modified/);
    press(list, "ArrowRight");
    expect(current(list)).toBe("Line 10, not staged");
    press(list, "ArrowDown");
    expect(current(list)).toBe("Line 60, not staged");
    press(list, "ArrowRight");
    expect(current(list)).toContain("old a2");
    // Past the last line of a hunk comes the first one of the next.
    press(list, "ArrowDown", "ArrowDown");
    expect(current(list)).toContain("old a3");
    press(list, "ArrowLeft");
    expect(current(list)).toBe("Line 90, not staged");
    press(list, "ArrowLeft");
    expect(current(list)).toMatch(/^a\.txt, Modified/);
    // From an open file Left closes it, and Down goes to the next one.
    press(list, "ArrowLeft");
    expect(within(list).getByRole("treeitem", { name: /^a\.txt/ }).getAttribute("aria-expanded")).toBe("false");
    press(list, "ArrowDown");
    expect(current(list)).toMatch(/^b\.txt, Modified/);
  });

  it("stages the line it is on, or the lines that were chosen", async () => {
    const { list } = await openReview();
    act(() => list.focus());
    press(list, "ArrowRight", "ArrowRight", "ArrowDown", "s");
    await waitFor(() => expect(calls("apply_hunk")).toEqual([expect.objectContaining({ hunkId: "a1", action: "stage", lineIndices: [1] })]));
    await waitFor(() => expect(client.isMutating() + client.isFetching()).toBe(0));

    press(list, "n", "ArrowRight", " ", "Shift+ArrowDown");
    expect(within(list).getByRole("button", { name: "Stage 2 lines, line 60 in a.txt" })).toBeTruthy();
    press(list, "s");
    await waitFor(() => expect(calls("apply_hunk")).toHaveLength(2));
    expect(calls("apply_hunk")[1]).toEqual(expect.objectContaining({ hunkId: "a2", lineIndices: [0, 1] }));
  });

  it("lets go of the chosen lines first on Escape, then of the line, then of the changes", async () => {
    const { list } = await openReview();
    act(() => list.focus());
    press(list, "ArrowRight", "ArrowRight", " ");
    expect(within(list).getByRole("button", { name: "Stage 1 line, line 10 in a.txt" })).toBeTruthy();
    press(list, "Escape");
    expect(within(list).getByRole("button", { name: "Stage hunk, line 10 in a.txt" })).toBeTruthy();
    expect(current(list)).toContain("old a1");
    press(list, "Escape");
    expect(current(list)).toBe("Line 10, not staged");
    expect(useWorkspace.getState().unfolded).toBe(LOOSE_END);
    press(list, "Escape");
    expect(useWorkspace.getState().unfolded).toBeNull();
  });

  it("chooses lines with the pointer, and as many as lie between with Shift", async () => {
    const { list } = await openReview();
    const lines: HTMLElement[] = [...list.querySelectorAll<HTMLElement>("[data-line]")];
    fireEvent.click(lines[0] as HTMLElement);
    fireEvent.click(lines[1] as HTMLElement, { shiftKey: true });
    await userEvent.click(within(list).getByRole("button", { name: "Stage 2 lines, line 10 in a.txt" }));
    await waitFor(() => expect(calls("apply_hunk")).toEqual([expect.objectContaining({ hunkId: "a1", lineIndices: [0, 1] })]));
  });

  it("does not stage parts of a file while whitespace is ignored", async () => {
    useUi.setState({ reviewIgnoreWhitespace: true });
    const { list } = await openReview();
    expect((within(list).getByRole("button", { name: "Stage hunk, line 10 in a.txt" }) as HTMLButtonElement).disabled).toBe(true);
    act(() => list.focus());
    press(list, "n", "s");
    expect(calls("apply_hunk")).toEqual([]);
  });
});
