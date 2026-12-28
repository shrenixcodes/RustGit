import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { RepositoryEntry } from "../services/types";

const invokeMock = vi.fn();
const pickMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: (...args: unknown[]) => pickMock(...args) }));

const { RepositorySwitcher } = await import("./RepositorySwitcher");
const { renderWithClient } = await import("../test/renderWithClient");
const { useWorkspace } = await import("../stores/workspace");
const { useUi } = await import("../stores/ui");

const entry = (id: number, name: string, more: Partial<RepositoryEntry> = {}): RepositoryEntry => ({ id, name, path: `D:/projects/${name}`, pinned: false, addedAt: 1, lastOpenedAt: null, ...more });
let known: RepositoryEntry[] = [];

beforeEach(() => {
  known = [entry(1, "RustGit", { pinned: true }), entry(2, "Lilt"), entry(3, "shelfy")];
  useWorkspace.setState({ activeRepositoryId: 1, activeRepositoryPath: "D:/projects/RustGit", focus: null, unfolded: null });
  useUi.setState({ switcher: null, sheet: null, form: null, openFailure: null });
  invokeMock.mockImplementation(async (command: string, args?: { id?: number; path?: string }) => {
    switch (command) {
      case "list_repositories":
        return known;
      case "open_repository":
        return known.find((candidate) => candidate.id === args?.id);
      case "add_repository":
        return entry(10, "new", { path: args?.path ?? "" });
      case "set_repository_pinned":
        return null;
      default:
        throw { kind: "internal", message: command };
    }
  });
});

afterEach(() => {
  cleanup();
  invokeMock.mockReset();
  pickMock.mockReset();
});

const trigger = () => screen.findByRole("button", { name: "Repository RustGit. Switch repository" });
const openList = async (): Promise<HTMLElement> => {
  renderWithClient(<RepositorySwitcher />);
  await userEvent.click(await trigger());
  return screen.findByRole("combobox", { name: "Repositories" });
};

describe("RepositorySwitcher", () => {
  it("lists every repository, marks the open one and starts at the one before", async () => {
    await openList();
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(within(screen.getByRole("option", { name: /^RustGit/ })).getByLabelText("open now")).toBeTruthy();
    expect(screen.getByRole("option", { name: /^Lilt/ }).getAttribute("aria-selected")).toBe("true");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(useWorkspace.getState().activeRepositoryId).toBe(2));
    expect(useUi.getState().switcher).toBeNull();
  });

  it("finds a repository by what is typed", async () => {
    const field: HTMLElement = await openList();
    await userEvent.type(field, "shel");
    expect(screen.getAllByRole("option").map((option) => option.getAttribute("aria-label"))).toEqual(["shelfy, D:/projects/shelfy"]);
    await userEvent.type(field, "x");
    expect(screen.getByText("No repository matches “shelx”.")).toBeTruthy();
  });

  it("leads to the ways to a new repository", async () => {
    await openList();
    await userEvent.click(screen.getByRole("button", { name: "New…" }));
    expect(useUi.getState()).toMatchObject({ form: "create", switcher: null });
    await userEvent.click(await trigger());
    await userEvent.click(screen.getByRole("button", { name: "Clone…" }));
    expect(useUi.getState().form).toBe("clone");
    await userEvent.click(await trigger());
    await userEvent.click(screen.getByRole("button", { name: "All repositories…" }));
    expect(useUi.getState().sheet).toBe("repositories");
  });

  it("opens a folder that is not in the list yet", async () => {
    pickMock.mockResolvedValue("D:/elsewhere/new");
    await openList();
    await userEvent.click(screen.getByRole("button", { name: "Open a folder…" }));
    await waitFor(() => expect(useWorkspace.getState().activeRepositoryId).toBe(10));
    expect(invokeMock).toHaveBeenCalledWith("add_repository", { path: "D:/elsewhere/new" });
  });

  it("offers what else can be done with a repository", async () => {
    await openList();
    fireEvent.contextMenu(screen.getByRole("option", { name: /^Lilt/ }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Pin to the top" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("set_repository_pinned", { id: 2, pinned: true }));
  });

  it("closes with Escape and gives the keyboard back, or with a click somewhere else", async () => {
    const field: HTMLElement = await openList();
    await userEvent.type(field, "{Escape}");
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(document.activeElement).toBe(await trigger());
    await userEvent.click(await trigger());
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});
