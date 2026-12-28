import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import type { ConflictVersions, FileStatus, StatusSnapshot } from "../services/types";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));

const { ThreadView } = await import("./ThreadView");
const { createQueryClient, refreshPaths } = await import("../services/queries");
const { useWorkspace, LOOSE_END } = await import("../stores/workspace");
const { usePreferences } = await import("../stores/preferences");
const { useNotices } = await import("../stores/notices");
const { useUi } = await import("../stores/ui");

const PATH = "src/lib.rs";
const block = (ours: string, theirs: string, [mine, other] = ["HEAD", "feature"]): string => `<<<<<<< ${mine}\n${ours}\n=======\n${theirs}\n>>>>>>> ${other}\n`;
const working = `fn a() {}\n${block("let x = 1;", "let x = 2;")}fn b() {}\n`;
const versions: ConflictVersions = {
  base: "fn a() {}\nlet x = 0;\nfn b() {}\n",
  ours: "fn a() {}\nlet x = 1;\nfn b() {}\n",
  theirs: "fn a() {}\nlet x = 2;\nfn b() {}\n",
  working,
  oursLabel: "HEAD (main)",
  theirsLabel: "feature",
  binary: false,
  tooLarge: false,
  oursSize: 34,
  theirsSize: 34,
  encoding: "utf8",
  workingId: "id-1",
};
const CHOSEN = "fn a() {}\nlet x = 2;\nfn b() {}\n";

/** What the backend has. */
let conflicted: boolean;
let served: ConflictVersions;
let resolveKeepsConflict: boolean;
let resolveError: unknown;
let inProgress: StatusSnapshot["inProgress"];

function status(): StatusSnapshot {
  const files: FileStatus[] = [{ path: PATH, originalPath: null, staged: null, unstaged: "unmerged", conflicted }];
  const resolved = conflicted ? {} : { resolved: [PATH] };
  return { branch: { head: "main", oid: "a".repeat(40), upstream: null, ahead: 0, behind: 0 }, files: conflicted ? files : [], inProgress, ...resolved };
}

beforeEach(() => {
  localStorage.clear();
  usePreferences.setState({ zoom: "thread" });
  useNotices.setState({ notice: null });
  useUi.setState({ search: "", commitDrafts: {}, conflictDrafts: {}, reviewLayout: "unified", reviewIgnoreWhitespace: false });
  useWorkspace.setState({ activeRepositoryId: 1, activeRepositoryPath: "D:/x", focus: LOOSE_END, unfolded: LOOSE_END, selectedChange: null });
  conflicted = true;
  served = versions;
  resolveKeepsConflict = false;
  resolveError = null;
  inProgress = "merging";
  invokeMock.mockImplementation(async (command: string) => {
    switch (command) {
      case "repository_status":
        return status();
      case "list_refs":
        return { head: { kind: "branch", name: "main" }, refs: [] };
      case "log_page":
        return { commits: [], hasMore: false };
      case "change_totals":
        return { files: [], added: 0, deleted: 0 };
      case "commit_context":
        return { authorName: "Ada", authorEmail: "a@x", signing: "off", head: null, inProgress };
      case "conflict_versions":
        return served;
      case "resolve_conflict":
        if (resolveError !== null) throw resolveError;
        if (!resolveKeepsConflict) conflicted = false;
        return status();
      case "reopen_conflict":
        conflicted = true;
        // Git writes the conflict anew, with its own names for the sides.
        served = { ...served, working: served.working.replace("<<<<<<< HEAD", "<<<<<<< ours").replace(">>>>>>> feature", ">>>>>>> theirs"), workingId: "id-again" };
        return status();
      case "abort_operation":
        inProgress = "none";
        return status();
      default:
        throw { kind: "internal", message: command };
    }
  });
});

afterEach(() => {
  cleanup();
  invokeMock.mockReset();
});

let client: QueryClient;

async function openResolver(): Promise<HTMLElement> {
  client = createQueryClient();
  render(
    <QueryClientProvider client={client}>
      <ThreadView repositoryId={1} />
    </QueryClientProvider>,
  );
  const fold: HTMLElement = await screen.findByRole("region", { name: "Uncommitted changes" });
  await userEvent.click(await within(fold).findByRole("button", { name: `Resolve… ${PATH}` }));
  // Reading it takes a moment; every form of the view ends with buttons that decide.
  await waitFor(() => expect(within(fold).queryByText("Reading the conflict…")).toBeNull());
  return fold;
}

/** What the watcher does when the file is saved by another program. */
async function saveOnDisk(content: string, workingId: string): Promise<void> {
  served = { ...served, working: content, workingId };
  await act(async () => refreshPaths(client, 1, [PATH]));
  await waitFor(() => expect(client.isFetching()).toBe(0));
}

const button = (fold: HTMLElement, name: string | RegExp): HTMLElement => within(fold).getByRole("button", { name });
const radio = (fold: HTMLElement, name: string): HTMLElement => within(fold).getByRole("radio", { name });
const isOff = (element: HTMLElement): boolean => element.hasAttribute("disabled") || element.getAttribute("aria-disabled") === "true";
/** Turns to what the file will be. */
async function resultOf(fold: HTMLElement): Promise<HTMLTextAreaElement> {
  await userEvent.click(radio(fold, "Result"));
  return within(fold).getByRole("textbox", { name: "Resolved file content" });
}
const sent = (resolution: object, basedOn = "id-1"): [string, object] => ["resolve_conflict", { id: 1, path: PATH, basedOn, resolution }];
const text = (content: string): object => ({ kind: "text", content, encoding: "utf8" });

describe("conflict resolution", () => {
  it("names both sides and does not mark a file resolved before everything is chosen", async () => {
    const fold: HTMLElement = await openResolver();
    expect(within(fold).getByText("HEAD (main)")).toBeTruthy();
    expect(within(fold).getByText("feature")).toBeTruthy();
    expect(within(fold).getByRole("region", { name: "Conflict 1, not resolved" })).toBeTruthy();
    expect(within(fold).getByText("Choose what to keep.")).toBeTruthy();
    expect(isOff(button(fold, "Mark resolved"))).toBe(true);
    // Nor does the merge go on.
    const banner = within(screen.getByRole("region", { name: "merge in progress" }));
    expect(banner.getByText("1 file has conflicts. Resolve it, then continue.")).toBeTruthy();
    expect(banner.queryByRole("button", { name: "Continue the merge" })).toBeNull();
  });

  it("puts the chosen side into the file and believes Git, not the click", async () => {
    const fold: HTMLElement = await openResolver();
    await userEvent.click(radio(fold, "Theirs"));
    expect(within(fold).getByRole("region", { name: "Conflict 1, resolved with theirs" })).toBeTruthy();
    expect((await resultOf(fold)).value).toBe(CHOSEN);
    await userEvent.click(button(fold, "Mark resolved"));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(...sent(text(CHOSEN))));
    // Git reports no conflict any more: the list is back and the merge can go on.
    expect(await screen.findByRole("button", { name: "Continue the merge" })).toBeTruthy();
    expect(within(fold).queryByRole("button", { name: "Mark resolved" })).toBeNull();
    expect(useNotices.getState().notice?.text).toBe("src/lib.rs is resolved.");
  });

  it("does not claim success when Git still reports the conflict", async () => {
    resolveKeepsConflict = true;
    const fold: HTMLElement = await openResolver();
    await userEvent.click(radio(fold, "Ours"));
    await userEvent.click(button(fold, "Mark resolved"));
    expect((await within(fold).findByRole("alert")).textContent).toBe("Git still reports a conflict in src/lib.rs, so it is not resolved.");
  });

  it("opens a resolved conflict again, from the notice and from the banner, with the choices as they were", async () => {
    const fold: HTMLElement = await openResolver();
    await userEvent.click(radio(fold, "Theirs"));
    await userEvent.click(button(fold, "Mark resolved"));
    await waitFor(() => expect(useNotices.getState().notice).not.toBeNull());
    act(() => useNotices.getState().notice?.action?.run());
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("reopen_conflict", { id: 1, path: PATH }));
    await userEvent.click(await within(fold).findByRole("button", { name: `Resolve… ${PATH}` }));
    expect(await within(fold).findByRole("region", { name: "Conflict 1, resolved with theirs" })).toBeTruthy();

    await userEvent.click(button(fold, "Mark resolved"));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(...sent(text(CHOSEN), "id-again")));
    await userEvent.click(await screen.findByRole("button", { name: "Resolved files" }));
    await userEvent.click(screen.getByRole("menuitem", { name: PATH }));
    await waitFor(() => expect(invokeMock.mock.calls.filter(([command]) => command === "reopen_conflict")).toHaveLength(2));
  });

  it("asks before a result keeps conflict markers", async () => {
    const fold: HTMLElement = await openResolver();
    expect((await resultOf(fold)).value).toBe(working);
    expect(isOff(button(fold, "Mark resolved"))).toBe(true);
    await userEvent.click(button(fold, "Keep the markers…"));
    const dialog = within(await screen.findByRole("dialog", { name: "The result still contains conflict markers" }));
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(invokeMock).not.toHaveBeenCalledWith("resolve_conflict", expect.anything());
    await userEvent.click(button(fold, "Keep the markers…"));
    await userEvent.click(screen.getByRole("button", { name: "Mark resolved anyway" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(...sent(text(working))));
  });

  it("edits a conflict by hand and takes a side for the whole file", async () => {
    const fold: HTMLElement = await openResolver();
    await userEvent.click(radio(fold, "Edit"));
    const typed = within(fold).getByRole<HTMLTextAreaElement>("textbox", { name: "Edited text for conflict 1" });
    expect(typed.value).toBe("let x = 1;\nlet x = 2;\n");
    // Whoever clicks on "Edit" wants to type.
    expect(document.activeElement).toBe(typed);
    await userEvent.clear(typed);
    await userEvent.type(typed, "let x = 3;");
    // What was typed does not run into the line after it.
    expect((await resultOf(fold)).value).toBe("fn a() {}\nlet x = 3;\nfn b() {}\n");
    await userEvent.click(button(fold, "Take ours for the whole file"));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(...sent({ kind: "ours" })));
  });

  it("keeps the arrow keys in the choices when they come by the text field", async () => {
    const fold: HTMLElement = await openResolver();
    act(() => radio(fold, "Ours").focus());
    // Ours, Theirs, Both, Both with theirs first, Edit, and on to Ours again.
    await userEvent.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(within(fold).getByRole("textbox", { name: "Edited text for conflict 1" })).toBeTruthy();
    expect(document.activeElement).toBe(radio(fold, "Edit"));
    await userEvent.keyboard("{ArrowRight}");
    expect(within(fold).getByRole("region", { name: "Conflict 1, resolved with ours" })).toBeTruthy();
  });

  it("lets somebody type into the result, and drops that only after asking", async () => {
    const fold: HTMLElement = await openResolver();
    await userEvent.click(radio(fold, "Theirs"));
    await userEvent.type(await resultOf(fold), "// end");
    await userEvent.click(radio(fold, "Conflicts"));
    expect(within(fold).queryByRole("region", { name: /^Conflict 1/ })).toBeNull();
    await userEvent.click(button(fold, "Go back to the choices…"));
    await userEvent.click(within(screen.getByRole("dialog", { name: "Drop what you typed?" })).getByRole("button", { name: "Drop it" }));
    expect(within(fold).getByRole("region", { name: "Conflict 1, resolved with theirs" })).toBeTruthy();
    expect((await resultOf(fold)).value).toBe(CHOSEN);
  });

  it("marks the file resolved with Ctrl+Enter, but not before it is", async () => {
    const fold: HTMLElement = await openResolver();
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    expect(invokeMock).not.toHaveBeenCalledWith("resolve_conflict", expect.anything());
    await userEvent.click(radio(fold, "Ours"));
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(...sent(text(versions.ours as string))));
  });

  it("counts what is left and leads to the next conflict", async () => {
    served = { ...versions, working: `${block("one", "eins")}same\n${block("two", "zwei")}` };
    const fold: HTMLElement = await openResolver();
    expect(within(fold).getByText("2 conflicts to resolve.")).toBeTruthy();
    const [first, second] = within(fold).getAllByRole("region", { name: /^Conflict \d, not resolved/ }) as [HTMLElement, HTMLElement];
    await userEvent.click(within(first).getByRole("radio", { name: "Both" }));
    expect(within(fold).getByText("1 of 2 conflicts left.")).toBeTruthy();
    await userEvent.click(button(fold, "Next one"));
    expect(second.contains(document.activeElement)).toBe(true);
  });

  it("goes through the conflicts at the end of a file, and moves nothing but its own list", async () => {
    served = { ...versions, working: `${block("one", "eins")}same\n${block("two", "zwei")}same\n${block("three", "drei")}` };
    const fold: HTMLElement = await openResolver();
    // Everything has room on the screen, so nothing can scroll.
    const blocks: HTMLElement[] = within(fold).getAllByRole("region", { name: /^Conflict \d, not resolved/ });
    blocks.forEach((element, index) => vi.spyOn(element, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100 + 100 * index, 800, 90)));
    const intoView = vi.fn();
    Object.assign(Element.prototype, { scrollIntoView: intoView });
    try {
      const visited: number[] = [];
      for (let press = 0; press < 4; press += 1) {
        await userEvent.click(button(fold, "Next one"));
        visited.push(blocks.findIndex((element) => element.contains(document.activeElement)));
      }
      expect(visited).toEqual([0, 1, 2, 0]);
      expect(intoView).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });

  it("shows what each side did to the whole file", async () => {
    const fold: HTMLElement = await openResolver();
    await userEvent.click(radio(fold, "Versions"));
    for (const line of ["let x = 0;", "let x = 1;", "let x = 2;"]) {
      const shown = [...fold.querySelectorAll(".rg-line-text")].map((element) => element.textContent);
      expect(shown).toContain(line);
    }
  });

  it("asks one question about a file that one side deleted", async () => {
    served = { ...versions, ours: null, oursSize: null, working: versions.theirs as string };
    const fold: HTMLElement = await openResolver();
    expect(within(fold).getByText("Ours deleted this file, and theirs changed it.")).toBeTruthy();
    expect(within(fold).queryByRole("button", { name: "Mark resolved" })).toBeNull();
    await userEvent.click(button(fold, "Delete the file"));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(...sent({ kind: "ours" })));
    expect(useNotices.getState().notice?.text).toBe("src/lib.rs is deleted.");
  });

  it("keeps a deleted file as it is on disk", async () => {
    served = { ...versions, theirs: null, theirsSize: null, working: versions.ours as string };
    const fold: HTMLElement = await openResolver();
    expect(within(fold).getByText("Theirs deleted this file, and ours changed it.")).toBeTruthy();
    await userEvent.click(button(fold, "Keep the file"));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(...sent({ kind: "on_disk" })));
  });

  it("says which version of a binary file stays, and never that it is deleted", async () => {
    served = { ...versions, binary: true, base: null, ours: null, theirs: null, working: "", oursSize: 12_400, theirsSize: 980 };
    const fold: HTMLElement = await openResolver();
    expect(within(fold).queryByRole("button", { name: /delete/i })).toBeNull();
    expect(button(fold, "Take ours").parentElement?.textContent).toContain("12 KB");
    expect(button(fold, "Take theirs").parentElement?.textContent).toContain("980 bytes");
    await userEvent.click(button(fold, "Use the file as it is on disk"));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(...sent({ kind: "on_disk" })));
  });

  it("gives an edited CRLF file its line endings back", async () => {
    served = { ...versions, working: working.replaceAll("\n", "\r\n") };
    const fold: HTMLElement = await openResolver();
    await userEvent.click(radio(fold, "Theirs"));
    await userEvent.type(await resultOf(fold), "// end");
    await userEvent.click(button(fold, "Mark resolved"));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(...sent(text(`${CHOSEN.replaceAll("\n", "\r\n")}// end`))));
  });

  it("keeps unfinished choices when the view is left", async () => {
    const fold: HTMLElement = await openResolver();
    await userEvent.click(radio(fold, "Theirs"));
    await userEvent.keyboard("{Escape}");
    expect(within(fold).queryByRole("button", { name: "Mark resolved" })).toBeNull();
    // The keyboard is back in the list, on the same file.
    expect(document.activeElement).toBe(within(fold).getByRole("tree", { name: "Changed files" }));
    await userEvent.keyboard("{Enter}");
    expect(await within(fold).findByRole("region", { name: "Conflict 1, resolved with theirs" })).toBeTruthy();
  });

  it("shows the file again when it was saved elsewhere and nothing is chosen yet", async () => {
    const fold: HTMLElement = await openResolver();
    await saveOnDisk("fn a() {}\nlet x = 12;\nfn b() {}\n", "id-2");
    expect(within(fold).queryByRole("radio", { name: "Conflicts" })).toBeNull();
    expect((await resultOf(fold)).value).toBe("fn a() {}\nlet x = 12;\nfn b() {}\n");
    await userEvent.click(button(fold, "Mark resolved"));
    // Nothing was edited here, so the bytes on disk are left alone.
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(...sent({ kind: "on_disk" }, "id-2")));
  });

  it("asks before choices replace a version that was saved elsewhere meanwhile", async () => {
    const fold: HTMLElement = await openResolver();
    await userEvent.click(radio(fold, "Theirs"));
    await saveOnDisk("fixed by hand\n", "id-2");
    expect((await within(fold).findByRole("alert")).textContent).toContain("The file changed on disk after you began");
    expect((await resultOf(fold)).value).toBe(CHOSEN);

    await userEvent.click(button(fold, "Mark resolved"));
    const dialog = within(await screen.findByRole("dialog", { name: "Replace the newer file on disk?" }));
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(invokeMock).not.toHaveBeenCalledWith("resolve_conflict", expect.anything());

    await userEvent.click(button(fold, "Start again with the file on disk"));
    expect((await resultOf(fold)).value).toBe("fixed by hand\n");
    expect(within(fold).queryByRole("alert")).toBeNull();
  });

  it("says that nothing was written when the file changed in the last moment", async () => {
    resolveError = { kind: "stale_diff", message: "changed" };
    const fold: HTMLElement = await openResolver();
    await userEvent.click(radio(fold, "Theirs"));
    await userEvent.click(button(fold, "Mark resolved"));
    expect((await within(fold).findByRole("alert")).textContent).toContain("nothing was written");
  });

  it("explains in a rebase that the sides are the other way round", async () => {
    inProgress = "rebasing";
    const fold: HTMLElement = await openResolver();
    expect(within(fold).getByText("In a rebase, ours is the branch you rebase onto, and theirs is your own commit.")).toBeTruthy();
    // A rebase has steps, a merge has not.
    expect(screen.getByRole("button", { name: "Skip this commit…" })).toBeTruthy();
  });

  it("aborts the merge only after asking", async () => {
    await openResolver();
    expect(screen.queryByRole("button", { name: "Skip this commit…" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Abort…" }));
    const dialog: HTMLElement = await screen.findByRole("dialog", { name: "Abort the merge?" });
    expect(dialog.textContent).toContain("What you did to resolve conflicts is lost.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Abort the merge" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("abort_operation", { id: 1 }));
  });
});
