import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { BranchStatus, FileStatus, Remote, StatusSnapshot } from "../services/types";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));

const { Keys } = await import("./Keys");
const { renderWithClient } = await import("../test/renderWithClient");
const { useActivity } = await import("../stores/activity");
const { useGitAction } = await import("../stores/gitAction");
const { useOperations } = await import("../stores/operations");
const { usePreferences } = await import("../stores/preferences");
const { useUi } = await import("../stores/ui");

const branch: BranchStatus = { head: "main", oid: "a".repeat(40), upstream: "origin/main", ahead: 0, behind: 0 };
let remotes: Remote[];
let nextOperation = 1;

beforeEach(() => {
  remotes = [{ name: "origin", fetchUrl: "https://example.invalid/a.git", pushUrl: null }];
  useOperations.setState({ operations: {} });
  useActivity.setState({ operations: [], unseenFailures: 0 });
  useGitAction.setState({ action: null });
  usePreferences.setState({ pullMode: "ff_only" });
  useUi.setState({ sheet: null, commitDrafts: {}, commitPress: 0 });
  invokeMock.mockImplementation(async (command: string) => {
    if (command.startsWith("start_")) return { operationId: `sync-${nextOperation++}` };
    if (command === "list_remotes") return remotes;
    if (command === "list_refs") return { head: { kind: "branch", name: "main" }, refs: [] };
    if (command === "cancel_operation") return true;
    throw { kind: "internal", message: command };
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  invokeMock.mockReset();
});

const show = (state: Partial<BranchStatus> = {}, files: FileStatus[] = []) =>
  renderWithClient(<Keys repositoryId={1} snapshot={{ branch: { ...branch, ...state }, files, inProgress: "none" } as StatusSnapshot} compact={false} />);
const key = (name: string | RegExp): Promise<HTMLButtonElement> => screen.findByRole<HTMLButtonElement>("button", { name });
const press = async (name: string | RegExp): Promise<void> => userEvent.click(await key(name));
const started = (command: string): unknown[] => invokeMock.mock.calls.filter(([name]) => name === command).map(([, args]) => args);
const lit = (element: HTMLElement): boolean => element.querySelector("[data-lit]") !== null;

describe("the four keys", () => {
  it("say what there is to do, and do it", async () => {
    show({ behind: 2 });
    expect(lit(await key("Pull, 2 commits"))).toBe(true);
    // Nothing of one's own is waiting.
    expect((await key("Push, all pushed")).disabled).toBe(true);
    await press("Pull, 2 commits");
    await waitFor(() => expect(started("start_pull")).toEqual([{ id: 1, mode: "ff_only" }]));
    cleanup();
    // The pull has ended.
    useOperations.setState({ operations: {} });
    useActivity.setState({ operations: [] });

    show();
    expect(lit(await key("Pull, up to date"))).toBe(false);
    await press("Fetch, origin");
    await waitFor(() => expect(started("start_fetch")).toEqual([{ id: 1, remote: null, prune: true, background: false }]));
  });

  it("ask for what they cannot know", async () => {
    show({ upstream: null });
    await press("Publish, new branch");
    expect(useGitAction.getState().action).toEqual({ kind: "publish", branch: "main" });
    cleanup();

    remotes = [];
    show();
    await press("Publish, repository");
    expect(useUi.getState().sheet).toBe("remotes");
  });

  it("turn into one that stops what takes long", async () => {
    show();
    await key("Fetch, origin");
    act(() => useOperations.getState().started({ operationId: "x", kind: "fetch", label: "Fetch all remotes", repositoryId: 1 }));
    // One thing at a time.
    expect((await key("Fetch, origin")).disabled).toBe(true);
    // What is over in a moment needs no key.
    expect(screen.queryByRole("button", { name: /^Stop/ })).toBeNull();
    await userEvent.click(await screen.findByRole("button", { name: "Stop, fetching" }, { timeout: 3000 }));
    expect(started("cancel_operation")).toEqual([{ operationId: "x" }]);
    // It keeps the keyboard, and does nothing any more.
    expect((await key("Stop, stopping")).getAttribute("aria-disabled")).toBe("true");
    await press("Stop, stopping");
    expect(started("cancel_operation")).toHaveLength(1);
  });

  it("take no notice of what RustGit does by itself", async () => {
    show();
    await key("Fetch, origin");
    act(() => useOperations.getState().started({ operationId: "y", kind: "fetch", label: "Fetch all remotes (automatic)", repositoryId: 1, background: true }));
    expect((await key("Fetch, origin")).disabled).toBe(false);
  });

  it("hand the commit over to the history, which knows the message", async () => {
    show({}, [{ path: "a", originalPath: null, staged: "modified", unstaged: null, conflicted: false }]);
    const commit = await key("Commit, 1 file");
    expect(lit(commit)).toBe(true);
    await userEvent.click(commit);
    expect(useUi.getState().commitPress).toBe(1);
  });
});
