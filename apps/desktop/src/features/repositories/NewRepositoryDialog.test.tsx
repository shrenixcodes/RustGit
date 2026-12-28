import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { RepositoryEntry } from "../../services/types";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

const { NewRepositoryDialog } = await import("./NewRepositoryDialog");
const { renderWithClient } = await import("../../test/renderWithClient");
const { usePreferences } = await import("../../stores/preferences");
const { useUi } = await import("../../stores/ui");
const { useWorkspace } = await import("../../stores/workspace");

const created: RepositoryEntry = { id: 4, name: "atlas", path: "D:/code/atlas", pinned: false, addedAt: 1, lastOpenedAt: 1 };
let failure: { kind: string; message: string } | null;

beforeEach(() => {
  failure = null;
  usePreferences.setState({ parentFolder: "D:/code" });
  useUi.setState({ form: "create", formFolder: null });
  useWorkspace.setState({ activeRepositoryId: null, activeRepositoryPath: null });
  invokeMock.mockImplementation(async (command: string, args: { readme?: boolean }) => {
    if (command === "list_repositories") return [];
    if (command === "init_repository") {
      if (failure !== null && args.readme === true) throw failure;
      return created;
    }
    throw { kind: "internal", message: command };
  });
});
afterEach(() => {
  cleanup();
  invokeMock.mockReset();
});
const sent = (): unknown[] => invokeMock.mock.calls.filter(([name]) => name === "init_repository").map(([, args]) => args);
const button = (name: string): HTMLButtonElement => screen.getByRole("button", { name });

describe("a new repository", () => {
  it("needs only a name, says where it will be, and is open at the end", async () => {
    renderWithClient(<NewRepositoryDialog />);
    expect(button("Create repository").disabled).toBe(true);
    await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "atlas");
    expect(screen.getByTitle("D:/code/atlas")).toBeTruthy();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: /gitignore/ }), "Rust");
    await userEvent.click(button("Create repository"));
    await waitFor(() => expect(useWorkspace.getState().activeRepositoryId).toBe(4));
    expect(sent()).toEqual([{ path: "D:/code/atlas", readme: true, gitignore: "rust" }]);
    expect(useUi.getState().form).toBeNull();
  });

  it("begins in a folder that is already there, without adding files to it", async () => {
    useUi.setState({ formFolder: "D:/work/old project" });
    renderWithClient(<NewRepositoryDialog />);
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Name" }).value).toBe("old project");
    expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /README/ }).checked).toBe(false);
    await userEvent.click(button("Create repository"));
    await waitFor(() => expect(sent()).toEqual([{ path: "D:/work/old project", readme: false }]));
  });

  it("offers to go on without files when Git does not know who one is", async () => {
    failure = { kind: "identity_missing", message: "Git has no name and email." };
    renderWithClient(<NewRepositoryDialog />);
    await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "atlas{Enter}");
    await userEvent.click(await screen.findByRole("button", { name: "Create it without files" }));
    await waitFor(() => expect(useWorkspace.getState().activeRepositoryId).toBe(4));
    expect(sent().at(-1)).toEqual({ path: "D:/code/atlas", readme: false });
  });
});
