import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { BranchStatus, RefEntry } from "../services/types";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));

const { BranchSwitcher, findBranches } = await import("./BranchSwitcher");
const { renderWithClient } = await import("../test/renderWithClient");
const { useGitAction } = await import("../stores/gitAction");
const { useUi } = await import("../stores/ui");

const NOW = Math.floor(Date.now() / 1000);
/** A branch whose last commit is some days old. */
const ref = (kind: RefEntry["kind"], shortName: string, days: number, more: Partial<RefEntry> = {}): RefEntry => ({ fullName: `refs/${kind}/${shortName}`, shortName, kind, oid: "a".repeat(40), upstream: null, ahead: null, behind: null, upstreamGone: false, lastCommitTime: NOW - days * 86_400, lastCommitSummary: "", ...more });
const branch: BranchStatus = { head: "main", oid: "a".repeat(40), upstream: "origin/main", ahead: 0, behind: 0 };
let refs: RefEntry[];

beforeEach(() => {
  useUi.setState({ switcher: null });
  useGitAction.setState({ action: null });
  refs = [
    ref("local", "main", 9, { upstream: "origin/main", ahead: 0, behind: 0 }),
    ref("local", "old", 20),
    ref("local", "feature/login", 1, { upstream: "origin/feature/login", ahead: 2, behind: 0 }),
    ref("remote", "origin/main", 9),
    ref("remote", "origin/review", 2),
    ref("remote", "origin/HEAD", 9),
    ref("tag", "v1", 9),
  ];
  invokeMock.mockImplementation(async (command: string) => {
    if (command === "list_refs") return { head: { kind: "branch", name: "main" }, refs };
    if (command === "list_remotes") return [{ name: "origin", fetchUrl: null, pushUrl: null }];
    throw { kind: "internal", message: command };
  });
});
afterEach(() => {
  cleanup();
  invokeMock.mockReset();
});

async function open(): Promise<HTMLElement> {
  renderWithClient(<BranchSwitcher repositoryId={1} branch={branch} />);
  await userEvent.click(screen.getByRole("button", { name: "Branch main. Switch branch" }));
  await screen.findAllByRole("option");
  return screen.getByRole("combobox", { name: "Branches" });
}
const options = (): (string | null)[] => screen.getAllByRole("option").map((option) => option.getAttribute("aria-label"));
const active = (field: HTMLElement): string | null | undefined => document.getElementById(field.getAttribute("aria-activedescendant") ?? "")?.getAttribute("aria-label");

describe("the list of branches", () => {
  it("has the current one first, then the newest, then what is only on a remote", async () => {
    const field: HTMLElement = await open();
    expect(options()).toEqual(["main, checked out", "feature/login, 2 to push", "old", "origin/review"]);
    expect(screen.getByText("Only on a remote")).toBeTruthy();
    // Enter goes to the branch one worked on before.
    expect(active(field)).toBe("feature/login, 2 to push");
    await userEvent.keyboard("{Enter}");
    expect(useGitAction.getState().action).toEqual({ kind: "switch", name: "feature/login" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Branch main. Switch branch" }));
  });

  it("closes without doing anything when the current branch is chosen", async () => {
    await open();
    await userEvent.click(screen.getByRole("option", { name: "main, checked out" }));
    expect(useGitAction.getState().action).toBeNull();
    expect(useUi.getState().switcher).toBeNull();
  });

  it("offers a new branch with the name that was typed, unless there is one", async () => {
    const field: HTMLElement = await open();
    await userEvent.type(field, "old");
    expect(options()).toEqual(["old"]);
    await userEvent.clear(field);
    await userEvent.type(field, "Fix the login");
    expect(options()).toEqual(["New branch Fix-the-login"]);
    await userEvent.keyboard("{Enter}");
    expect(useGitAction.getState().action).toEqual({ kind: "create", startPoint: null, from: "main", name: "Fix-the-login" });
  });

  it("offers everything else that can be done with a branch", async () => {
    await open();
    const row: HTMLElement = screen.getByRole("option", { name: "old" });
    await userEvent.hover(row);
    await userEvent.click(within(row).getByRole("button", { name: "More for old", hidden: true }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    expect(useGitAction.getState().action).toEqual({ kind: "delete", name: "old" });
    expect(useUi.getState().switcher).toBeNull();
  });

  it("finds branches by words in any order, those that start with them first", () => {
    const names = (query: string): string[] => findBranches([ref("local", "fix/login", 1), ref("local", "login", 1), ref("local", "other", 1)], query).map((entry) => entry.shortName);
    expect(names("login")).toEqual(["login", "fix/login"]);
    expect(names("LOGIN fix")).toEqual(["fix/login"]);
    expect(names("  ")).toHaveLength(3);
  });
});
