import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FileStatus, StatusSnapshot } from "../services/types";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));

const { OperationBanner } = await import("./OperationBanner");
const { NoticeRegion } = await import("../app/NoticeRegion");
const { renderWithClient } = await import("../test/renderWithClient");
const { useNotices } = await import("../stores/notices");
const { useWorkspace, LOOSE_END } = await import("../stores/workspace");

const file = (path: string, extra: Partial<FileStatus> = {}): FileStatus => ({ path, originalPath: null, staged: null, unstaged: "modified", conflicted: false, ...extra });
const during = (inProgress: StatusSnapshot["inProgress"], files: FileStatus[] = [], resolved?: string[]): StatusSnapshot => ({
  branch: { head: "main", oid: "a".repeat(40), upstream: null, ahead: 0, behind: 0 },
  files,
  inProgress,
  ...(resolved !== undefined && { resolved }),
});
const show = (status: StatusSnapshot) =>
  renderWithClient(
    <>
      <OperationBanner repositoryId={1} status={status} />
      <NoticeRegion />
    </>,
  );
const buttons = (name: RegExp): string[] => within(screen.getByRole("region", { name })).getAllByRole("button").map((button) => button.textContent ?? "");
const commands = (): string[] => invokeMock.mock.calls.map(([command]) => command as string);

beforeEach(() => {
  useNotices.setState({ notice: null });
  useWorkspace.setState({ unfolded: null });
  invokeMock.mockImplementation(async (command: string) => (command === "abort_operation" ? during("none") : { outcome: "completed", conflicted: [], reason: null, status: during("none") }));
});
afterEach(() => {
  cleanup();
  invokeMock.mockReset();
});

describe("in the middle of a merge, rebase, cherry-pick or revert", () => {
  it("leads to the conflicts first", async () => {
    show(during("merging", [file("a", { conflicted: true }), file("b", { conflicted: true })]));
    expect(screen.getByText("2 files have conflicts. Resolve them, then continue.")).toBeTruthy();
    expect(buttons(/^merge in progress$/)).toEqual(["Abort…", "Show conflicts"]);
    await userEvent.click(screen.getByRole("button", { name: "Show conflicts" }));
    expect(useWorkspace.getState().unfolded).toBe(LOOSE_END);
    // They are on screen now.
    expect(buttons(/^merge in progress$/)).toEqual(["Abort…"]);
  });

  it("goes on when everything is resolved, and says how it ended", async () => {
    show(during("cherry_picking", [file("a", { staged: "modified", unstaged: null })], ["a"]));
    expect(buttons(/^cherry-pick in progress$/)).toEqual(["1 resolved", "Abort…", "Skip this commit…", "Continue the cherry-pick"]);
    await userEvent.click(screen.getByRole("button", { name: "Continue the cherry-pick" }));
    expect(await screen.findByText("The cherry-pick is finished.")).toBeTruthy();
    expect(commands()).toContain("continue_operation");
  });

  it("offers to skip a commit of which nothing is left, instead of a continue that Git refuses", async () => {
    show(during("cherry_picking"));
    expect(screen.getByText("Nothing is left of this commit: everything in it is already here.")).toBeTruthy();
    expect(buttons(/^cherry-pick in progress$/)).toEqual(["Abort…", "Skip this commit"]);
    await userEvent.click(screen.getByRole("button", { name: "Skip this commit" }));
    expect(commands()).toEqual(["skip_operation"]);
  });

  it("does not offer it either while changes are there, but none is staged", () => {
    show(during("reverting", [file("other")]));
    expect(screen.getByText("Nothing is staged for this commit. Stage what belongs to it, or skip it.")).toBeTruthy();
    expect(buttons(/^revert in progress$/)).toEqual(["Abort…", "Skip this commit"]);
  });

  it("asks before what was resolved is lost", async () => {
    show(during("rebasing", [file("a", { conflicted: true })]));
    await userEvent.click(screen.getByRole("button", { name: "Abort…" }));
    const question = within(screen.getByRole("dialog", { name: "Abort the rebase?" }));
    expect(commands()).toEqual([]);
    await userEvent.click(question.getByRole("button", { name: "Abort the rebase" }));
    expect(await screen.findByText("The rebase is off. Everything is as it was before.")).toBeTruthy();
  });
});
