import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { RepositoryEntry } from "../../services/types";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

const { CloneDialog, addressFrom, directoryNameFor } = await import("./CloneDialog");
const { renderWithClient } = await import("../../test/renderWithClient");
const { handleFinished } = await import("../../services/network");
const { useNotices } = await import("../../stores/notices");
const { useOperations } = await import("../../stores/operations");
const { usePreferences } = await import("../../stores/preferences");
const { useUi } = await import("../../stores/ui");
const { useWorkspace } = await import("../../stores/workspace");

const entry: RepositoryEntry = { id: 9, name: "atlas", path: "D:/code/atlas", pinned: false, addedAt: 1, lastOpenedAt: 5 };
let nextOperation = 1;
let operation: string;

beforeEach(() => {
  usePreferences.setState({ cloneSource: "address", parentFolder: "D:/code" });
  useUi.setState({ form: "clone", sheet: null });
  useWorkspace.setState({ activeRepositoryId: null, activeRepositoryPath: null });
  useNotices.setState({ notice: null });
  useOperations.setState({ operations: {} });
  operation = `clone-${nextOperation++}`;
  invokeMock.mockImplementation(async (command: string) => {
    switch (command) {
      case "list_repositories":
        return [entry];
      case "start_clone":
        return { operationId: operation };
      case "open_repository":
        return entry;
      case "cancel_operation":
        return true;
      default:
        throw { kind: "internal", message: command };
    }
  });
});
afterEach(() => {
  cleanup();
  invokeMock.mockReset();
});

const calls = (command: string): unknown[] => invokeMock.mock.calls.filter(([name]) => name === command).map(([, args]) => args);
const finish = (outcome: "succeeded" | "failed" | "cancelled", error: { kind: string; message: string } | null = null): void =>
  act(() => handleFinished({ operationId: operation, repositoryId: outcome === "succeeded" ? 9 : null, outcome, error } as never, null));

/** Fills in the form and starts. */
async function clone(address: string): Promise<void> {
  renderWithClient(<CloneDialog />);
  const form = within(screen.getByRole("dialog", { name: "Clone a repository" }));
  await userEvent.type(form.getByRole("textbox", { name: "Address" }), address);
  await userEvent.click(form.getByRole("button", { name: "Clone" }));
}

describe("cloning", () => {
  it("understands how GitHub writes a repository, and names the folder as Git would", () => {
    expect(addressFrom(" tauri-apps/tauri ")).toBe("https://github.com/tauri-apps/tauri.git");
    expect(addressFrom("tauri-apps/tauri.git")).toBe("https://github.com/tauri-apps/tauri.git");
    expect(addressFrom("git@host:team/app.git")).toBe("git@host:team/app.git");
    expect(addressFrom("D:/code/app")).toBe("D:/code/app");
    expect(directoryNameFor("https://github.com/a/rustgit.git/")).toBe("rustgit");
    expect(directoryNameFor("git@host:app.git")).toBe("app");
  });

  it("says where the files go, shows how far it is, and opens the repository at the end", async () => {
    renderWithClient(<CloneDialog />);
    const form = within(screen.getByRole("dialog", { name: "Clone a repository" }));
    expect(form.getByRole<HTMLButtonElement>("button", { name: "Clone" }).disabled).toBe(true);
    await userEvent.type(form.getByRole("textbox", { name: "Address" }), "team/atlas");
    expect(form.getByText("https://github.com/team/atlas.git")).toBeTruthy();
    expect(form.getByTitle("D:/code/atlas")).toBeTruthy();
    await userEvent.keyboard("{Enter}");
    expect(calls("start_clone")).toEqual([{ url: "https://github.com/team/atlas.git", parentDirectory: "D:/code", directoryName: "atlas" }]);

    const cloning = within(await screen.findByRole("dialog", { name: "Cloning atlas" }));
    act(() => useOperations.getState().progressed(operation, "Receiving objects", { current: 5, total: 20 }));
    expect(cloning.getByText("Receiving objects 5 of 20")).toBeTruthy();
    finish("succeeded");
    await waitFor(() => expect(useWorkspace.getState().activeRepositoryId).toBe(9));
    expect(useUi.getState().form).toBeNull();
  });

  it("goes on when the window is closed, and offers to open it when it is there", async () => {
    await clone("team/atlas");
    await userEvent.click(await screen.findByRole("button", { name: "Keep working" }));
    expect(useUi.getState().form).toBeNull();
    cleanup();
    finish("succeeded");
    await waitFor(() => expect(useNotices.getState().notice?.text).toBe("Cloned atlas."));
    expect(useWorkspace.getState().activeRepositoryId).toBeNull();
    expect(useNotices.getState().notice?.action?.label).toBe("Open");
  });

  it("goes back to what was typed when it did not work out", async () => {
    await clone("team/atlas");
    await screen.findByRole("dialog", { name: "Cloning atlas" });
    finish("failed", { kind: "git_command_failed", message: "Repository not found" });
    const form = within(await screen.findByRole("dialog", { name: "Clone a repository" }));
    expect(form.getByText("atlas was not cloned")).toBeTruthy();
    expect(form.getByText(/Repository not found/)).toBeTruthy();
    expect(form.getByRole<HTMLInputElement>("textbox", { name: "Address" }).value).toBe("team/atlas");
    // The form takes the keyboard a moment after it is there.
    await waitFor(() => expect(document.activeElement).toBe(form.getByRole("textbox", { name: "Address" })));
  });

  it("can be stopped, and says that nothing is left", async () => {
    await clone("team/atlas");
    await userEvent.click(await screen.findByRole("button", { name: "Cancel the clone" }));
    expect(calls("cancel_operation")).toEqual([{ operationId: operation }]);
    finish("cancelled");
    expect(await screen.findByText("Cancelled. Nothing was left in the folder.")).toBeTruthy();
  });

  it("refuses a folder name that Windows does not have", async () => {
    renderWithClient(<CloneDialog />);
    await userEvent.type(screen.getByRole("textbox", { name: "Address" }), "team/atlas");
    await userEvent.type(screen.getByRole("textbox", { name: "Name of the new folder" }), "a:b");
    expect(screen.getByRole("alert").textContent).toMatch(/A folder name cannot contain/);
    const name: HTMLElement = screen.getByRole("textbox", { name: "Name of the new folder" });
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(name.getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Clone" }).disabled).toBe(true);
  });
});
