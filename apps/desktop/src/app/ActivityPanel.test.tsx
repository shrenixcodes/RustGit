import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CommandRecord } from "../services/types";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));

const { ActivityPanel, formatDuration } = await import("./ActivityPanel");
const { renderWithClient } = await import("../test/renderWithClient");
const { useActivity } = await import("../stores/activity");
const { useWorkspace } = await import("../stores/workspace");

const command = (sequence: number, more: Partial<CommandRecord>): CommandRecord => ({ sequence, startedAt: sequence, durationMs: 12, cwd: "D:/a", args: ["status"], exitCode: 0, stderr: "", ...more }) as CommandRecord;

beforeEach(() => {
  useWorkspace.setState({ activeRepositoryId: 1 });
  useActivity.setState({ operations: [], unseenFailures: 0 });
  invokeMock.mockImplementation(async (name: string) => {
    if (name === "list_repositories") return [{ id: 1, name: "alpha", path: "D:/a", pinned: false, addedAt: 1, lastOpenedAt: 1 }];
    if (name === "command_history") return [command(1, {}), command(2, { args: ["push", "origin"], exitCode: 1, stderr: "rejected" }), command(3, { args: ["fetch"], exitCode: null })];
    throw { kind: "internal", message: name };
  });
});
afterEach(() => {
  cleanup();
  invokeMock.mockReset();
});

describe("the activity list", () => {
  it("says how everything ended, the newest first, and keeps what still runs when it is cleared", async () => {
    const { started, finished } = useActivity.getState();
    started(1, "Commit", 1, 1_000);
    finished(1, null, 1_250);
    started(2, "Push", 1, 2_000);
    finished(2, { kind: "push_rejected", message: "The remote has new commits." }, 63_000);
    started(3, "Fetch", 1, 90_000);
    renderWithClient(<ActivityPanel />);
    await screen.findAllByText("alpha");
    const rows: HTMLElement[] = within(screen.getByRole("list", { name: "What happened" })).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([expect.stringContaining("Fetch"), expect.stringContaining("Push"), expect.stringContaining("Commit")]);
    expect(rows[0]?.textContent).toContain("running");
    expect(rows[1]?.textContent).toMatch(/failed1 min 1 sThe remote has new commits\./);
    expect(rows[2]?.textContent).toContain("250 ms");
    expect(within(rows[2] as HTMLElement).getByLabelText("done")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    // Not available any more, but it keeps the keyboard.
    expect(screen.getByRole("button", { name: "Clear" }).getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Clear" }));
  });

  it("does not call a merge done that stopped half way", async () => {
    const { started, finished } = useActivity.getState();
    started(1, "Merge feature", 1, 1_000);
    finished(1, null, 1_250, "Conflicts in src/a.ts");
    renderWithClient(<ActivityPanel />);
    const row: HTMLElement = screen.getByRole("listitem");
    expect(row.textContent).toMatch(/waits for you250 msConflicts in src\/a\.ts$/);
    expect(within(row).queryByLabelText("done")).toBeNull();
    // Nothing went wrong, so nothing is flagged.
    expect(useActivity.getState().unseenFailures).toBe(0);
  });

  it("has seen a failure as soon as it is open", () => {
    act(() => {
      useActivity.getState().started(1, "Push", 1);
      useActivity.getState().finished(1, { kind: "push_rejected", message: "no" });
    });
    expect(useActivity.getState().unseenFailures).toBe(1);
    renderWithClient(<ActivityPanel />);
    expect(useActivity.getState().unseenFailures).toBe(0);
  });

  it("shows the Git commands behind it, with what Git said when one failed", async () => {
    renderWithClient(<ActivityPanel />);
    expect(screen.getByText("Nothing yet since RustGit was started.")).toBeTruthy();
    await userEvent.click(screen.getByRole("radio", { name: "Git commands" }));
    const rows: HTMLElement[] = within(await screen.findByRole("list", { name: "Git commands" })).getAllByRole("listitem");
    expect(rows.map((row) => within(row).getByText(/^git /).textContent)).toEqual(["git fetch", "git push origin", "git status"]);
    expect(rows[0]?.textContent).toContain("stopped");
    expect(rows[1]?.textContent).toContain("ended with 1");
    expect(within(rows[1] as HTMLElement).getByText("rejected")).toBeTruthy();
  });

  it("writes how long something took so that it can be read at once", () => {
    expect([0.4, 980, 1_234, 12_340, 61_000].map(formatDuration)).toEqual(["0 ms", "980 ms", "1.23 s", "12.3 s", "1 min 1 s"]);
  });
});
