import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { RepositoryEntry } from "../services/types";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

const { AppShell } = await import("./AppShell");
const { renderWithClient } = await import("../test/renderWithClient");
const { useWorkspace } = await import("../stores/workspace");
const { useUi } = await import("../stores/ui");
const { useNotices } = await import("../stores/notices");
const { useActivity } = await import("../stores/activity");

const alpha: RepositoryEntry = { id: 7, name: "alpha", path: "D:/code/alpha", pinned: false, addedAt: 1, lastOpenedAt: 1 };
const status = { branch: { head: "main", oid: "a".repeat(40), upstream: null, ahead: 0, behind: 0 }, files: [], inProgress: "none" };
/** What the backend answers; a function is called, so that it can fail or wait. */
let answers: Record<string, () => unknown> = {};

function rememberPath(path: string): void {
  localStorage.setItem("rustgit.workspace", JSON.stringify({ state: { lastRepositoryPath: path }, version: 3 }));
}

beforeEach(() => {
  localStorage.clear();
  useWorkspace.setState({ activeRepositoryId: null, activeRepositoryPath: null, focus: null, unfolded: null });
  useUi.setState({ sheet: null, paletteOpen: false, switcher: null, form: null, openFailure: null });
  useNotices.setState({ notice: null });
  useActivity.setState({ operations: [], unseenFailures: 0 });
  answers = {
    list_repositories: () => [alpha],
    open_repository: () => alpha,
    repository_status: () => status,
    list_refs: () => ({ head: { kind: "branch", name: "main" }, refs: [] }),
    log_page: () => ({ commits: [], hasMore: false }),
    list_remotes: () => [],
    remove_repository: () => null,
  };
  invokeMock.mockImplementation(async (command: string) => {
    const answer = answers[command];
    if (answer === undefined) throw { kind: "internal", message: command };
    return answer();
  });
});

afterEach(() => {
  cleanup();
  invokeMock.mockReset();
});

const fail = (kind: string, message: string) => () => {
  throw { kind, message };
};

describe("AppShell", () => {
  it("reopens the last repository by its path, and says only its name until it is there", async () => {
    rememberPath("D:/code/alpha");
    let arrive: (entry: RepositoryEntry) => void = () => {};
    answers.open_repository = () => new Promise<RepositoryEntry>((resolve) => (arrive = resolve));
    renderWithClient(<AppShell />);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("open_repository", { id: 7 }));
    expect(screen.getByText("Opening alpha…")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Choose a repository" })).toBeNull();
    await act(async () => arrive(alpha));
    await waitFor(() => expect(useWorkspace.getState().activeRepositoryId).toBe(7));
    expect(useWorkspace.getState().activeRepositoryPath).toBe("D:/code/alpha");
    expect(await screen.findByRole("tree", { name: "History" })).toBeTruthy();
  });

  it("shows the list when the remembered path is not registered", async () => {
    rememberPath("D:/elsewhere/other");
    renderWithClient(<AppShell />);
    await screen.findByRole("button", { name: "Open alpha" }, { timeout: 5000 });
    expect(invokeMock).not.toHaveBeenCalledWith("open_repository", expect.anything());
    expect(useWorkspace.getState().activeRepositoryId).toBeNull();
  });

  it("explains why the last repository does not open, and what helps", async () => {
    rememberPath("D:/code/alpha");
    answers.open_repository = fail("not_a_repository", "'D:/code/alpha' is not inside a Git repository.");
    renderWithClient(<AppShell />);
    const alert: HTMLElement = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not reopen alpha");
    for (const name of ["Locate…", "Try again", "Remove from list"]) expect(screen.getByRole("button", { name })).toBeTruthy();
    expect(useWorkspace.getState().activeRepositoryId).toBeNull();
  });

  it("says when the folder of the open repository has gone, instead of showing what was in it", async () => {
    answers.repository_status = fail("invalid_path", "There is no folder 'D:/code/alpha'.");
    useWorkspace.setState({ activeRepositoryId: 7, activeRepositoryPath: "D:/code/alpha" });
    renderWithClient(<AppShell />);
    expect(await screen.findByRole("heading", { name: "The folder is not there" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Switch branch/ })).toBeNull();
    answers.repository_status = () => status;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("tree", { name: "History" })).toBeTruthy();
    expect(invokeMock.mock.calls.filter(([command]) => command === "watch_repository").length).toBeGreaterThan(1);
  });

  it("takes a repository without a folder off the list and promises nothing about its files", async () => {
    answers.repository_status = fail("invalid_path", "There is no folder 'D:/code/alpha'.");
    useWorkspace.setState({ activeRepositoryId: 7, activeRepositoryPath: "D:/code/alpha" });
    renderWithClient(<AppShell />);
    await userEvent.click(await screen.findByRole("button", { name: "Remove from list" }));
    await waitFor(() => expect(useWorkspace.getState().activeRepositoryId).toBeNull());
    expect(useNotices.getState().notice?.text).toBe("alpha is off the list.");
  });

  it("keeps the history on the screen when reading it again fails, and says that it may be old", async () => {
    useWorkspace.setState({ activeRepositoryId: 7, activeRepositoryPath: "D:/code/alpha" });
    renderWithClient(<AppShell />);
    await screen.findByRole("tree", { name: "History" });
    answers.repository_status = fail("git_command_failed", "git status failed (exit code 128).");
    await userEvent.keyboard("{F5}");
    expect((await screen.findByRole("alert")).textContent).toContain("What you see may be out of date.");
    expect(screen.getByRole("tree", { name: "History" })).toBeTruthy();
  });

  it("opens the settings from the menu and the commands with Ctrl+K", async () => {
    renderWithClient(<AppShell />);
    await screen.findByRole("button", { name: "Open alpha" }, { timeout: 5000 });
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.click(screen.getByRole("menuitem", { name: /^Settings…/ }));
    expect(useUi.getState().sheet).toBe("settings");
    expect(await screen.findByRole("heading", { name: "Settings" }, { timeout: 5000 })).toBeTruthy();
    act(() => useUi.setState({ sheet: null }));
    await userEvent.keyboard("{Control>}k{/Control}");
    expect(useUi.getState().paletteOpen).toBe(true);
    expect(await screen.findByRole("dialog", { name: "Commands" })).toBeTruthy();
  });
});
