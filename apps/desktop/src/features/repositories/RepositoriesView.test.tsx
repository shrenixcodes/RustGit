import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { RepositoryEntry } from "../../services/types";

const invokeMock = vi.fn();
const dialogOpenMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: (...args: unknown[]) => dialogOpenMock(...args) }));

const { RepositoriesView } = await import("./RepositoriesView");
const { renderWithClient } = await import("../../test/renderWithClient");
const { useWorkspace } = await import("../../stores/workspace");
const { useUi } = await import("../../stores/ui");
const { useNotices } = await import("../../stores/notices");

function entry(id: number, name: string, overrides: Partial<RepositoryEntry> = {}): RepositoryEntry {
  return { id, name, path: `D:/code/${name}`, pinned: false, addedAt: 1, lastOpenedAt: null, ...overrides };
}

let repositories: RepositoryEntry[] = [];
/** Why "open_repository" fails for a folder. */
let broken: Record<string, { kind: string; message: string }> = {};

beforeEach(() => {
  repositories = [];
  broken = { "D:/code/gone": { kind: "not_a_repository", message: "'D:/code/gone' is not inside a Git repository." } };
  useWorkspace.setState({ activeRepositoryId: null, focus: null, unfolded: null });
  useUi.setState({ openFailure: null, sheet: null, form: null });
  useNotices.setState({ notice: null });
  invokeMock.mockImplementation(async (command: string, args?: { id?: number; path?: string }) => {
    switch (command) {
      case "list_repositories":
        return repositories;
      case "add_repository": {
        const failure = broken[args?.path ?? ""];
        if (failure !== undefined) throw failure;
        const added: RepositoryEntry = entry(10, "added", { path: args?.path ?? "" });
        repositories = [...repositories, added];
        return added;
      }
      case "open_repository": {
        const found: RepositoryEntry = repositories.find((item: RepositoryEntry) => item.id === args?.id) as RepositoryEntry;
        const failure = broken[found.path];
        if (failure !== undefined) throw failure;
        return found;
      }
      case "git_info":
        return { version: "2.0", executable: "git" };
      case "remove_repository":
        repositories = repositories.filter((item: RepositoryEntry) => item.id !== args?.id);
        return null;
      default:
        throw { kind: "internal", message: `unexpected command ${command}` };
    }
  });
});

afterEach(() => {
  cleanup();
  invokeMock.mockReset();
  dialogOpenMock.mockReset();
});

describe("RepositoriesView", () => {
  it("shows an empty state when no repositories are registered", async () => {
    renderWithClient(<RepositoriesView />);
    expect(await screen.findByText("No repositories yet")).toBeTruthy();
  });

  it("adds the folder picked in the dialog and opens it", async () => {
    dialogOpenMock.mockResolvedValue("D:/code/added");
    renderWithClient(<RepositoriesView />);
    await screen.findByText("No repositories yet");

    await userEvent.click(screen.getByRole("button", { name: "Open a folder…" }));

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("add_repository", { path: "D:/code/added" }));
    await waitFor(() => expect(useWorkspace.getState().activeRepositoryId).toBe(10));
    expect(useWorkspace.getState().focus).toBe("now");
  });

  it("does nothing when the folder dialog is cancelled", async () => {
    dialogOpenMock.mockResolvedValue(null);
    renderWithClient(<RepositoriesView />);
    await screen.findByText("No repositories yet");

    await userEvent.click(screen.getByRole("button", { name: "Open a folder…" }));

    await waitFor(() => expect(dialogOpenMock).toHaveBeenCalled());
    expect(invokeMock).not.toHaveBeenCalledWith("add_repository", expect.anything());
  });

  it("explains a missing repository and offers to remove it from the list", async () => {
    repositories = [entry(1, "gone")];
    renderWithClient(<RepositoriesView />);

    await userEvent.click(await screen.findByRole("button", { name: "Open gone" }));

    const alert: HTMLElement = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not open gone");
    expect(alert.textContent).toContain("it is not a Git repository any more");
    await userEvent.click(within(alert).getByRole("button", { name: "Remove from list" }));

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("remove_repository", { id: 1 }));
    expect(await screen.findByText("No repositories yet")).toBeTruthy();
  });

  it("says that a folder is not there, and opens the place where it is now", async () => {
    repositories = [entry(1, "moved", { pinned: true })];
    broken["D:/code/moved"] = { kind: "invalid_path", message: "The folder 'D:/code/moved' is not there." };
    dialogOpenMock.mockResolvedValue("E:/new/moved");
    renderWithClient(<RepositoriesView />);

    await userEvent.click(await screen.findByRole("button", { name: "Open moved" }));
    const alert: HTMLElement = await screen.findByRole("alert");
    expect(alert.textContent).toContain("The folder is not there");
    await userEvent.click(within(alert).getByRole("button", { name: "Locate…" }));

    // The new place is in the list, pinned like the old one, before the old one goes.
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("remove_repository", { id: 1 }));
    const commands: string[] = invokeMock.mock.calls.map(([command]) => command as string);
    expect(commands.indexOf("add_repository")).toBeLessThan(commands.indexOf("remove_repository"));
    expect(invokeMock).toHaveBeenCalledWith("add_repository", { path: "E:/new/moved" });
    expect(invokeMock).toHaveBeenCalledWith("set_repository_pinned", { id: 10, pinned: true });
    expect(useWorkspace.getState().activeRepositoryPath).toBe("E:/new/moved");
  });

  it("offers to begin a repository in a folder that is none", async () => {
    broken["D:/plain"] = { kind: "not_a_repository", message: "'D:/plain' is not inside a Git repository." };
    dialogOpenMock.mockResolvedValue("D:/plain");
    renderWithClient(<RepositoriesView />);
    await userEvent.click(await screen.findByRole("button", { name: "Open a folder…" }));
    await userEvent.click(await screen.findByRole("button", { name: "Create a repository in it…" }));
    expect(useUi.getState()).toMatchObject({ form: "create", formFolder: "D:/plain" });
  });

  it("puts a repository back that was taken off the list", async () => {
    repositories = [entry(1, "alpha")];
    renderWithClient(<RepositoriesView />);
    await userEvent.click(await screen.findByRole("button", { name: "More for alpha" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Remove from list" }));
    await waitFor(() => expect(useNotices.getState().notice?.text).toBe("alpha is off the list. Its files are still in D:/code/alpha."));
    expect(await screen.findByText("No repositories yet")).toBeTruthy();
    useNotices.getState().notice?.action?.run();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("add_repository", { path: "D:/code/alpha" }));
  });

  it("leaves nothing behind for the next repository that gets the same id", async () => {
    repositories = [entry(1, "alpha"), entry(2, "beta")];
    const { client } = renderWithClient(<RepositoriesView />);
    client.setQueryData(["repositories", 1, "status"], "of alpha");
    client.setQueryData(["repositories", 1, "log", {}], "of alpha");
    client.setQueryData(["repositories", 2, "status"], "of beta");
    useUi.getState().setCommitDraft(1, { summary: "alpha only", description: "", amend: null, before: null });
    useUi.getState().setCommitDraft(2, { summary: "beta only", description: "", amend: null, before: null });
    useWorkspace.getState().openRepository(1, "D:/code/alpha");

    await userEvent.click(await screen.findByRole("button", { name: "More for alpha" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Remove from list" }));
    await waitFor(() => expect(client.getQueriesData({ queryKey: ["repositories", 1] })).toEqual([]));
    expect(useWorkspace.getState().activeRepositoryId).toBeNull();
    expect(client.getQueryData(["repositories", 2, "status"])).toBe("of beta");
    expect(Object.keys(useUi.getState().commitDrafts)).toEqual(["2"]);
  });

  it("opens the one that was asked for last, whatever answers first", async () => {
    repositories = [entry(1, "slow"), entry(2, "quick")];
    let answer!: (value: RepositoryEntry) => void;
    const fallback = invokeMock.getMockImplementation() as (command: string, args?: unknown) => Promise<unknown>;
    invokeMock.mockImplementation((command: string, args?: { id?: number }) =>
      command === "open_repository" && args?.id === 1 ? new Promise((resolve) => (answer = resolve)) : fallback(command, args),
    );
    renderWithClient(<RepositoriesView />);
    await userEvent.click(await screen.findByRole("button", { name: "Open slow" }));
    await userEvent.click(screen.getByRole("button", { name: "Open quick" }));
    await waitFor(() => expect(useWorkspace.getState().activeRepositoryId).toBe(2));
    answer(entry(1, "slow"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(useWorkspace.getState().activeRepositoryId).toBe(2);
  });

  it("does not offer a search in a list that is seen at once", async () => {
    repositories = [entry(1, "alpha"), entry(2, "beta")];
    renderWithClient(<RepositoriesView />);
    await screen.findByRole("button", { name: "Open alpha" });
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("filters repositories by name or path", async () => {
    repositories = ["alpha", "beta", "gamma", "delta", "epsilon"].map((name, index) => entry(index + 1, name));
    renderWithClient(<RepositoriesView />);
    await screen.findByRole("button", { name: "Open alpha" });

    await userEvent.type(screen.getByRole("searchbox"), "bet");

    expect(screen.queryByRole("button", { name: "Open alpha" })).toBeNull();
    expect(screen.getByRole("button", { name: "Open beta" })).toBeTruthy();
  });
});
