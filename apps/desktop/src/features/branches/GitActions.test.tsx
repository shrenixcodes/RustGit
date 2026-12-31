import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FileStatus, IntegrationResult, RefEntry, RefList, Remote, StatusSnapshot } from "../../services/types";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));

const { GitActions } = await import("./GitActions");
const { NoticeRegion } = await import("../../app/NoticeRegion");
const { renderWithClient } = await import("../../test/renderWithClient");
const { handleFinished } = await import("../../services/network");
const { useActivity } = await import("../../stores/activity");
const { askGit, useGitAction } = await import("../../stores/gitAction");
const { useNotices } = await import("../../stores/notices");
const { usePreferences } = await import("../../stores/preferences");
const { useUi } = await import("../../stores/ui");
const { useWorkspace, LOOSE_END } = await import("../../stores/workspace");

const OID = "a".repeat(40);
const changed: FileStatus = { path: "src/a.ts", originalPath: null, staged: null, unstaged: "modified", conflicted: false };
const remote = (name: string): Remote => ({ name, fetchUrl: `https://example.invalid/${name}.git`, pushUrl: null });
function ref(kind: RefEntry["kind"], shortName: string, upstream: string | null = null): RefEntry {
  return { fullName: `refs/${kind}/${shortName}`, shortName, kind, oid: OID, upstream, ahead: 0, behind: 0, upstreamGone: false, lastCommitTime: 1, lastCommitSummary: "" };
}

let status: StatusSnapshot;
let refs: RefList;
let remotes: Remote[];
let integration: IntegrationResult;
/** The answer of a command that fails, once. */
let failure: { command: string; error: unknown } | null;
/** Numbers of the long operations: never the same one twice, as in the backend. */
let nextOperation = 1;
let operations: string[];

beforeEach(() => {
  status = { branch: { head: "main", oid: OID, upstream: "origin/main", ahead: 0, behind: 0 }, files: [], inProgress: "none" };
  refs = { head: { kind: "branch", name: "main" }, refs: [ref("local", "main", "origin/main"), ref("local", "feature", "origin/feature"), ref("remote", "origin/feature"), ref("remote", "origin/review")] };
  remotes = [remote("origin")];
  integration = { outcome: "completed", conflicted: [], reason: null, status };
  failure = null;
  operations = [];
  useActivity.setState({ operations: [], unseenFailures: 0 });
  useGitAction.setState({ action: null });
  useNotices.setState({ notice: null });
  usePreferences.setState({ pullMode: "ff_only" });
  useUi.setState({ sheet: null });
  useWorkspace.setState({ activeRepositoryId: 1, activeRepositoryPath: "D:/a", focus: null, unfolded: null });
  invokeMock.mockImplementation(async (command: string) => {
    if (failure?.command === command) {
      const { error } = failure;
      failure = null;
      throw error;
    }
    if (command.startsWith("start_")) {
      operations.push(`op-${nextOperation++}`);
      return { operationId: operations.at(-1) };
    }
    switch (command) {
      case "repository_status":
      case "create_stash":
      case "checkout_branch":
        return status;
      case "list_refs":
      case "create_branch":
      case "rename_branch":
      case "delete_branch":
      case "set_upstream":
        return refs;
      case "list_remotes":
        return remotes;
      case "list_repositories":
        return [{ id: 1, name: "alpha", path: "D:/a", pinned: false, addedAt: 1, lastOpenedAt: 1 }];
      case "merge_branch":
      case "rebase_branch":
      case "cherry_pick":
      case "revert_commit":
        return integration;
      default:
        throw { kind: "internal", message: command };
    }
  });
});

afterEach(() => {
  cleanup();
  invokeMock.mockReset();
});

/** Opens the window with everything read, then asks for something. */
async function ask(action: Parameters<typeof askGit>[0]): Promise<void> {
  renderWithClient(
    <>
      <GitActions repositoryId={1} />
      <NoticeRegion />
    </>,
  );
  await waitFor(() => expect(["repository_status", "list_refs", "list_remotes", "list_repositories"].every((command) => calls(command).length > 0)).toBe(true));
  // The answers arrive after the current task.
  await act(async () => {});
  act(() => askGit(action));
}
const dialog = async (name: string) => within(await screen.findByRole("dialog", { name }));
const calls = (command: string): unknown[] => invokeMock.mock.calls.filter(([name]) => name === command).map(([, args]) => args);
const said = (text: string): Promise<HTMLElement> => within(screen.getByRole("status")).findByText(text);
/** The backend says that the long operation that was started ends. */
async function finished(error: { kind: string; message: string } | null = null): Promise<void> {
  await waitFor(() => expect(operations).toHaveLength(1));
  act(() => handleFinished({ operationId: operations[0], repositoryId: 1, outcome: error === null ? "succeeded" : "failed", error } as never, null));
}

describe("switching branches", () => {
  it("switches at once when nothing is at stake", async () => {
    await ask({ kind: "switch", name: "feature" });
    expect(await said("Switched to feature.")).toBeTruthy();
    expect(calls("checkout_branch")).toEqual([{ id: 1, name: "feature", mode: "keep_changes" }]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(useGitAction.getState().action).toBeNull();
  });

  it("asks what happens to uncommitted changes, and leads to the stash they went into", async () => {
    status = { ...status, files: [changed] };
    await ask({ kind: "switch", name: "feature" });
    const question = await dialog("Switch to feature?");
    expect(question.getByText("You have 1 changed file on main.")).toBeTruthy();
    expect(question.getByRole<HTMLInputElement>("radio", { name: /^Take them along to feature/ }).checked).toBe(true);
    await userEvent.click(question.getByRole("radio", { name: /^Leave them on main/ }));
    await userEvent.click(question.getByRole("button", { name: "Stash and switch" }));

    expect(await said("Switched to feature. Your changes are in a stash.")).toBeTruthy();
    expect(calls("create_stash")).toEqual([{ id: 1, message: "Changes on main", includeUntracked: true }]);
    expect(calls("checkout_branch")).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Show stashes" }));
    expect(useUi.getState().sheet).toBe("stashes");
  });

  it("explains why it could not switch", async () => {
    failure = { command: "checkout_branch", error: { kind: "git", message: "fatal: index file corrupt" } };
    await ask({ kind: "switch", name: "feature" });
    const told = await dialog("RustGit could not switch to feature");
    expect(told.getByText(/index file corrupt/)).toBeTruthy();
    await userEvent.click(told.getByRole("button", { name: "Close" }));
    expect(useGitAction.getState().action).toBeNull();
  });
});

describe("branches", () => {
  it("turns what is typed into a name that Git takes, and says so", async () => {
    await ask({ kind: "create", startPoint: null, from: "main" });
    const form = await dialog("New branch");
    expect(form.getByText("It starts at main.")).toBeTruthy();
    const name = form.getByRole("textbox", { name: "Name" });
    await userEvent.type(name, "feature");
    expect(form.getByText("There is already a branch named feature.")).toBeTruthy();
    expect(form.getByRole<HTMLButtonElement>("button", { name: "Create and switch" }).disabled).toBe(true);
    await userEvent.clear(name);
    await userEvent.type(name, "Fix the login{Enter}");
    expect(await said("Created Fix-the-login and switched to it.")).toBeTruthy();
    expect(calls("create_branch")).toEqual([{ id: 1, name: "Fix-the-login", startPoint: null, checkout: true }]);
  });

  it("creates one without switching to it", async () => {
    await ask({ kind: "create", startPoint: OID, from: "a commit", name: "later" });
    const form = await dialog("New branch");
    await userEvent.click(form.getByRole("checkbox", { name: "Switch to it" }));
    await userEvent.click(form.getByRole("button", { name: "Create branch" }));
    expect(await said("Created later.")).toBeTruthy();
    expect(calls("create_branch")).toEqual([{ id: 1, name: "later", startPoint: OID, checkout: false }]);
  });

  it("renames one, and says that the remote one keeps its name", async () => {
    await ask({ kind: "rename", name: "feature" });
    const form = await dialog("Rename feature");
    expect(form.getByText("origin/feature keeps its name.")).toBeTruthy();
    expect(form.getByRole<HTMLButtonElement>("button", { name: "Rename" }).disabled).toBe(true);
    await userEvent.type(form.getByRole("textbox", { name: "Name" }), "-2{Enter}");
    expect(await said("Renamed feature to feature-2.")).toBeTruthy();
    expect(calls("rename_branch")).toEqual([{ id: 1, from: "feature", to: "feature-2" }]);
  });

  it("deletes one, says where it ended, and brings it back as it was", async () => {
    await ask({ kind: "delete", name: "feature" });
    const question = await dialog("Delete the branch feature?");
    expect(question.getByText("This removes it here. origin/feature stays.")).toBeTruthy();
    // Without its last commit in the list, nobody could go back to it later.
    await userEvent.click(question.getByRole("button", { name: "Delete branch" }));
    expect(await said("Deleted feature. Its last commit is aaaaaaa.")).toBeTruthy();
    expect(calls("delete_branch")).toEqual([{ id: 1, name: "feature", force: false }]);
    expect(useActivity.getState().operations[0]?.label).toBe("Delete branch feature (was aaaaaaa)");

    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(await said("feature is back.")).toBeTruthy();
    expect(calls("create_branch")).toEqual([{ id: 1, name: "feature", startPoint: OID, checkout: false }]);
    expect(calls("set_upstream")).toEqual([{ id: 1, branch: "feature", upstream: "origin/feature" }]);
  });

  it("asks once more when commits would be hard to find, and says when a branch cannot come back", async () => {
    failure = { command: "delete_branch", error: { kind: "branch_not_fully_merged", message: "not merged" } };
    await ask({ kind: "delete", name: "feature" });
    await userEvent.click((await dialog("Delete the branch feature?")).getByRole("button", { name: "Delete branch" }));
    const again = await dialog("Delete feature anyway?");
    expect(again.getByText(/It has commits that are not in origin\/feature/)).toBeTruthy();
    expect(document.activeElement).toBe(again.getByRole("button", { name: "Cancel" }));
    await userEvent.click(again.getByRole("button", { name: "Delete anyway" }));
    expect(calls("delete_branch").at(-1)).toEqual({ id: 1, name: "feature", force: true });

    failure = { command: "create_branch", error: { kind: "branch_exists", message: "There is a branch of this name." } };
    await userEvent.click(await screen.findByRole("button", { name: "Undo" }));
    expect(await said("feature did not come back: There is a branch of this name.")).toBeTruthy();
    expect(calls("set_upstream")).toHaveLength(0);
  });

  it("lets a branch follow another remote one, or none", async () => {
    await ask({ kind: "track", name: "feature" });
    const form = await dialog("Upstream of feature");
    const list = form.getByRole<HTMLSelectElement>("combobox", { name: "Remote branch" });
    expect(list.value).toBe("origin/feature");
    await userEvent.selectOptions(list, "None");
    await userEvent.click(form.getByRole("button", { name: "Save" }));
    expect(await said("feature follows no remote branch now.")).toBeTruthy();
    expect(calls("set_upstream")).toEqual([{ id: 1, branch: "feature", upstream: null }]);
  });

  it("names the remote and the repository before a branch disappears for everybody", async () => {
    await ask({ kind: "delete_remote", remote: "origin", branch: "review" });
    const question = await dialog("Delete review on origin?");
    expect(question.getByText(/disappears for everyone who uses this remote of alpha/)).toBeTruthy();
    expect(question.getByText("https://example.invalid/origin.git")).toBeTruthy();
    await userEvent.click(question.getByRole("button", { name: "Delete on origin" }));
    expect(calls("start_delete_remote_branch")).toEqual([{ id: 1, remote: "origin", branch: "review" }]);
    await finished();
    expect(await said("Deleted review on origin.")).toBeTruthy();
  });
});

describe("bringing commits together", () => {
  it("rebases after saying what happens to the published commits, and shows the conflicts", async () => {
    integration = { outcome: "conflicts", conflicted: ["src/a.ts"], reason: null, status };
    await ask({ kind: "rebase", onto: "feature" });
    const question = await dialog("Rebase main onto feature?");
    expect(question.getByText(/origin\/main has to be replaced with a force push/)).toBeTruthy();
    await userEvent.click(question.getByRole("button", { name: "Rebase" }));
    expect(await said("The rebase stopped: 1 file has conflicts.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Show conflicts" }));
    expect(useWorkspace.getState().unfolded).toBe(LOOSE_END);
  });

  it("repeats what Git said when it stopped without a conflict", async () => {
    integration = { outcome: "conflicts", conflicted: [], reason: "the tests are red", status };
    await ask({ kind: "merge", source: "feature" });
    await userEvent.click((await dialog("Merge feature into main?")).getByRole("button", { name: "Merge" }));
    expect(await said("The merge stopped and waits for you. Git says: the tests are red")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(usePreferences.getState().activityOpen).toBe(true);
    expect(useActivity.getState().operations[0]).toMatchObject({ label: "Merge feature", outcome: "stopped", waitsFor: "the tests are red" });
  });

  it("names the files that are in the way of a cherry-pick", async () => {
    failure = { command: "cherry_pick", error: { kind: "would_overwrite_changes", message: "x", details: { paths: ["src/a.ts", "src/b.ts"] } } };
    await ask({ kind: "cherry_pick", oid: OID, summary: "Fix the total" });
    const question = await dialog("Cherry-pick onto main?");
    await userEvent.click(question.getByRole("button", { name: "Cherry-pick" }));
    const alert: HTMLElement = await question.findByRole("alert");
    expect(alert.textContent).toContain("src/a.ts\nsrc/b.ts");
    expect(alert.textContent).toContain("Commit or stash them first.");
    // Asked again when they are out of the way, it goes through.
    await userEvent.click(question.getByRole("button", { name: "Cherry-pick" }));
    expect(await said("Applied aaaaaaa to main.")).toBeTruthy();
  });

  it("says that staged changes are in the way when Git names no files", async () => {
    failure = { command: "cherry_pick", error: { kind: "would_overwrite_changes", message: "x", details: { paths: [] } } };
    await ask({ kind: "cherry_pick", oid: OID, summary: "Fix the total" });
    const question = await dialog("Cherry-pick onto main?");
    await userEvent.click(question.getByRole("button", { name: "Cherry-pick" }));
    expect((await question.findByRole("alert")).textContent).toBe("Nothing has changed: your staged changes are in the way.Commit or stash them first.");
  });

  it("says so when there was nothing to add or to undo", async () => {
    integration = { outcome: "up_to_date", conflicted: [], reason: null, status };
    await ask({ kind: "cherry_pick", oid: OID, summary: "Fix the total" });
    await userEvent.click((await dialog("Cherry-pick onto main?")).getByRole("button", { name: "Cherry-pick" }));
    expect(await said("main already has everything from aaaaaaa.")).toBeTruthy();
    act(() => askGit({ kind: "revert", oid: OID, summary: "Fix the total" }));
    await userEvent.click((await dialog("Revert aaaaaaa?")).getByRole("button", { name: "Revert" }));
    expect(await said("Nothing of aaaaaaa is left on main to undo.")).toBeTruthy();
  });

  it("joins two sides with new commits the way one chooses, and remembers it only when asked to", async () => {
    status = { ...status, branch: { ...status.branch, ahead: 2, behind: 1 } };
    await ask({ kind: "integrate", thenPush: true });
    const question = await dialog("main and origin/main both have new commits");
    expect(question.getByText("You have 2 commits that origin/main does not have, and it has 1 commit that you do not have.")).toBeTruthy();
    await userEvent.click(question.getByRole("radio", { name: /^Rebase/ }));
    await userEvent.click(question.getByRole("button", { name: "Rebase and push" }));
    expect(calls("start_pull")).toEqual([{ id: 1, mode: "rebase" }]);
    expect(usePreferences.getState().pullMode).toBe("ff_only");
    // The push waits for the pull.
    expect(calls("start_push")).toHaveLength(0);
    await finished();
    await waitFor(() => expect(calls("start_push")).toEqual([{ remote: null, branch: null, id: 1, setUpstream: false, forceWithLease: false }]));

    act(() => askGit({ kind: "integrate", thenPush: false }));
    const again = await dialog("main and origin/main both have new commits");
    await userEvent.click(again.getByRole("checkbox", { name: "Always do it this way" }));
    await userEvent.click(again.getByRole("button", { name: "Merge" }));
    expect(usePreferences.getState().pullMode).toBe("merge");
  });

  it("does not push after a pull that failed", async () => {
    await ask({ kind: "integrate", thenPush: true });
    await userEvent.click((await dialog("main and origin/main both have new commits")).getByRole("button", { name: "Merge and push" }));
    await finished({ kind: "authentication_failed", message: "denied" });
    expect(await said("Pull and merge failed: the remote did not accept your sign-in.")).toBeTruthy();
    expect(calls("start_push")).toHaveLength(0);
  });
});

describe("publishing", () => {
  const publish = { remote: "origin", branch: "feature", id: 1, setUpstream: true, forceWithLease: false };

  it("publishes at once when there is one remote", async () => {
    await ask({ kind: "publish", branch: "feature" });
    await waitFor(() => expect(calls("start_push")).toEqual([publish]));
    expect(screen.queryByRole("dialog")).toBeNull();
    await finished();
    expect(await said("Published feature to origin.")).toBeTruthy();
  });

  it("asks which one when there are several, and starts at origin", async () => {
    remotes = [remote("backup"), remote("origin")];
    await ask({ kind: "publish", branch: "feature" });
    const form = await dialog("Publish feature");
    expect(form.getByRole<HTMLSelectElement>("combobox", { name: "Remote" }).value).toBe("origin");
    await userEvent.selectOptions(form.getByRole("combobox", { name: "Remote" }), "backup");
    await userEvent.click(form.getByRole("button", { name: "Publish" }));
    expect(calls("start_push")).toEqual([{ ...publish, remote: "backup" }]);
  });

  it("leads to the remotes when there is none", async () => {
    remotes = [];
    await ask({ kind: "publish", branch: "feature" });
    await waitFor(() => expect(useUi.getState().sheet).toBe("remotes"));
    expect(calls("start_push")).toHaveLength(0);
  });

  it("asks before a force push, and says what will be gone", async () => {
    status = { ...status, branch: { ...status.branch, ahead: 1, behind: 3 } };
    await ask({ kind: "force_push" });
    const question = await dialog("Force push main of alpha?");
    expect(question.getByText(/Replaces origin\/main with yours\. 3 commits that are only there will be gone/)).toBeTruthy();
    await userEvent.click(question.getByRole("button", { name: "Cancel" }));
    expect(calls("start_push")).toHaveLength(0);
    act(() => askGit({ kind: "force_push" }));
    await userEvent.click((await dialog("Force push main of alpha?")).getByRole("button", { name: "Force push" }));
    expect(calls("start_push")).toEqual([{ remote: null, branch: null, id: 1, setUpstream: false, forceWithLease: true }]);
  });
});

describe("one question at a time", () => {
  it("keeps the question that is open, and forgets it with the repository", async () => {
    await ask({ kind: "rename", name: "feature" });
    act(() => askGit({ kind: "force_push" }));
    expect(await dialog("Rename feature")).toBeTruthy();
    cleanup();
    expect(useGitAction.getState().action).toBeNull();
  });
});

describe("edge cases in switching and publishing", () => {
  it("offers Stash and switch when cached changed count is 0 but checkout hits would_overwrite_changes", async () => {
    failure = { command: "checkout_branch", error: { kind: "would_overwrite_changes", message: "dirty", details: { paths: ["src/a.ts"] } } };
    await ask({ kind: "switch", name: "feature" });
    const question = await dialog("Switch to feature?");
    expect(question.getByText("You have uncommitted changes on main.")).toBeTruthy();
    expect(question.getByRole("alert").textContent).toContain("src/a.ts");
    await userEvent.click(question.getByRole("button", { name: "Stash and switch" }));
    expect(await said("Switched to feature. Your changes are in a stash.")).toBeTruthy();
    expect(calls("create_stash")).toEqual([{ id: 1, message: "Changes on main", includeUntracked: true }]);
  });

  it("validates alternate branch names against refs and surfaces branch_exists on submission", async () => {
    await ask({ kind: "switch", name: "origin/feature" });
    const form = await dialog("You already have a branch named feature");
    const input = form.getByRole("textbox", { name: "Name of the new branch" });
    await userEvent.type(input, "main");
    expect(form.getByText("There is already a branch named main.")).toBeTruthy();
    expect(form.getByRole<HTMLButtonElement>("button", { name: "Create and switch" }).disabled).toBe(true);

    await userEvent.clear(input);
    failure = { command: "create_branch", error: { kind: "branch_exists", message: "Branch already exists on disk." } };
    await userEvent.type(input, "feature-alt{Enter}");
    expect(await form.findByText(/Branch already exists on disk\./)).toBeTruthy();
  });

  it("waits for refs and remotes before auto-starting switch or publish", async () => {
    let resolveRefs!: (value: RefList) => void;
    let resolveRemotes!: (value: Remote[]) => void;
    const baseImpl = invokeMock.getMockImplementation() as (cmd: string) => Promise<unknown>;
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "list_refs") return new Promise<RefList>((r) => (resolveRefs = r));
      if (cmd === "list_remotes") return new Promise<Remote[]>((r) => (resolveRemotes = r));
      return baseImpl(cmd);
    });

    renderWithClient(
      <>
        <GitActions repositoryId={1} />
        <NoticeRegion />
      </>,
    );
    await waitFor(() => expect(calls("repository_status")).toHaveLength(1));
    await act(async () => {});

    act(() => askGit({ kind: "switch", name: "origin/feature" }));
    await act(async () => {});
    expect(calls("checkout_branch")).toHaveLength(0);
    await act(async () => resolveRefs(refs));
    expect(await dialog("You already have a branch named feature")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

    act(() => askGit({ kind: "publish", branch: "feature" }));
    await act(async () => {});
    expect(calls("start_push")).toHaveLength(0);
    await act(async () => resolveRemotes(remotes));
    await waitFor(() => expect(calls("start_push")).toHaveLength(1));
  });
});
