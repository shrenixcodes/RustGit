import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { StatusSnapshot } from "../services/types";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));

const { TopBar } = await import("./TopBar");
const { renderWithClient } = await import("../test/renderWithClient");
const { useWorkspace } = await import("../stores/workspace");
const { usePreferences } = await import("../stores/preferences");
const { useUi } = await import("../stores/ui");
const { useOperations } = await import("../stores/operations");

const tracking = { head: "main", oid: "a".repeat(40), upstream: "origin/main", ahead: 2, behind: 0 };
let status: StatusSnapshot;

beforeEach(() => {
  status = { branch: tracking, files: [], inProgress: "none" } as StatusSnapshot;
  usePreferences.setState({ zoom: "thread" });
  useUi.setState({ switcher: null, sheet: null, paletteOpen: false, search: "", searchOpen: false });
  useOperations.setState({ operations: {} });
  useWorkspace.setState({ activeRepositoryId: 1, activeRepositoryPath: "D:/a", focus: null, unfolded: null });
  invokeMock.mockImplementation(async (command: string) => {
    switch (command) {
      case "list_repositories":
        return [{ id: 1, name: "alpha", path: "D:/a", pinned: false, addedAt: 1, lastOpenedAt: 1 }];
      case "list_refs":
        return { head: { kind: "branch", name: "main" }, refs: [] };
      case "repository_status":
        return status;
      case "list_remotes":
        return [{ name: "origin", fetchUrl: "https://example.com/a.git", pushUrl: "https://example.com/a.git" }];
      default:
        throw { kind: "internal", message: command };
    }
  });
});

afterEach(() => {
  cleanup();
  invokeMock.mockReset();
});

const bar = () => within(screen.getByRole("banner", { name: "Repository" }));

describe("TopBar", () => {
  it("names the repository and its branch, and offers what helps next", async () => {
    renderWithClient(<TopBar />);
    expect(await bar().findByRole("button", { name: "Repository alpha. Switch repository" })).toBeTruthy();
    expect(await bar().findByRole("button", { name: "Branch main. Switch branch" })).toBeTruthy();
    expect(await bar().findByRole("button", { name: "Push, 2 commits" })).toBeTruthy();
    // The same on the display: a name, and below it the number.
    expect(bar().getByText("to push").parentElement?.textContent).toBe("to push2");
    expect(bar().getByText("to pull").parentElement?.textContent).toBe("to pull0");
  });

  it("says that the folder is gone, and offers nothing that needs it", async () => {
    status = undefined as unknown as StatusSnapshot;
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "list_repositories") return [{ id: 1, name: "alpha", path: "D:/a", pinned: false, addedAt: 1, lastOpenedAt: 1 }];
      throw { kind: command === "repository_status" ? "invalid_path" : "internal", message: command };
    });
    renderWithClient(<TopBar />);
    expect(await bar().findByText("not found")).toBeTruthy();
    for (const name of ["Fetch", "Pull", "Push", "Commit"]) expect(bar().getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(true);
  });

  it("says what Git is in the middle of", async () => {
    status = { ...status, inProgress: "rebasing" };
    renderWithClient(<TopBar />);
    await userEvent.click(await bar().findByRole("button", { name: /^rebasing/ }));
    expect(useWorkspace.getState().unfolded).toBe("now");
  });

  it("shows Git's own words and counts while something runs", async () => {
    renderWithClient(<TopBar />);
    await bar().findByRole("button", { name: "Push, 2 commits" });
    expect(bar().queryByRole("progressbar")).toBeNull();
    act(() => {
      useOperations.getState().started({ operationId: "x", kind: "fetch", label: "Fetch all remotes", repositoryId: 1 });
      useOperations.getState().progressed("x", "Receiving objects", { current: 412, total: 1_024 });
    });
    expect(bar().getByText("Receiving objects 412 of 1,024")).toBeTruthy();
    const progress: HTMLElement = bar().getByRole("progressbar", { name: "Fetch all remotes" });
    expect(progress.getAttribute("aria-valuenow")).toBe("412");
    // Also while somebody searches, where there is no room for the words.
    act(() => useUi.getState().requestSearchFocus());
    expect(bar().getByRole("progressbar", { name: "Fetch all remotes" })).toBeTruthy();
    expect(bar().queryByText("Receiving objects 412 of 1,024")).toBeNull();
  });

  it("switches between the history and the map", async () => {
    renderWithClient(<TopBar />);
    const key = (): HTMLElement => bar().getByRole("button", { name: /^Map/ });
    expect(key().getAttribute("aria-pressed")).toBe("false");
    await userEvent.click(key());
    await waitFor(() => expect(usePreferences.getState().zoom).toBe("map"));
    expect(key().getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(key());
    expect(usePreferences.getState().zoom).toBe("thread");
  });

  it("shows the name of the repository that is about to be open", () => {
    useWorkspace.setState({ activeRepositoryId: null, activeRepositoryPath: null });
    renderWithClient(<TopBar reopening="alpha" />);
    expect(bar().getByText("alpha")).toBeTruthy();
    expect(bar().queryByRole("button", { name: /^Map|^Commit/ })).toBeNull();
    // The ways to another one are there already.
    expect(bar().getByRole("button", { name: "Open, a folder" })).toBeTruthy();
  });
});
