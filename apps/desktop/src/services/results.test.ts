import { beforeEach, describe, expect, it } from "vitest";
import type { StartOptions } from "./network";
import { explainFailure, tellResult } from "./results";
import type { CommandError, ErrorKind, OperationFinishedEvent } from "./types";
import { useGitAction } from "../stores/gitAction";
import { useNotices } from "../stores/notices";
import { usePreferences } from "../stores/preferences";
import { LOOSE_END, useWorkspace } from "../stores/workspace";

const pull: StartOptions = { kind: "pull", label: "Pull", repositoryId: 1, done: "Pulled.", start: () => Promise.reject(new Error("not used")) };
const error = (kind: ErrorKind, message = "", paths?: string[]): CommandError => ({ kind, message, ...(paths === undefined ? {} : { details: { paths } }) }) as CommandError;
const ended = (outcome: OperationFinishedEvent["outcome"], more: Partial<OperationFinishedEvent> = {}): OperationFinishedEvent => ({ operationId: "x", repositoryId: 1, outcome, error: null, ...more }) as OperationFinishedEvent;
const told = () => useNotices.getState().notice;

beforeEach(() => {
  useNotices.setState({ notice: null });
  useGitAction.setState({ action: null });
  useWorkspace.setState({ activeRepositoryId: 1, unfolded: null });
  usePreferences.setState({ activityOpen: false });
});

describe("how an operation ended", () => {
  it("is said in one sentence", () => {
    tellResult(pull, ended("succeeded"));
    expect(told()).toMatchObject({ text: "Pulled.", tone: "done" });
    tellResult(pull, ended("cancelled"));
    expect(told()).toMatchObject({ text: "Pull: cancelled.", tone: "done" });
    tellResult({ ...pull, kind: "fetch", done: "Fetched." }, ended("succeeded", { unchanged: true }));
    expect(told()?.text).toBe("Fetched. There is nothing new.");
  });

  it("is not said when RustGit did it by itself, or when somebody else tells it", () => {
    tellResult({ ...pull, background: true }, ended("failed", { error: error("git_command_failed", "offline") }));
    const { done: _, ...silent } = pull;
    tellResult(silent, ended("succeeded"));
    expect(told()).toBeNull();
  });

  it("asks how to join two sides, but only in the repository that is open", () => {
    tellResult({ ...pull, thenPush: true }, ended("failed", { error: error("diverged", "Both have new commits.") }));
    expect(useGitAction.getState().action).toEqual({ kind: "integrate", thenPush: true });
    expect(told()).toBeNull();

    useGitAction.setState({ action: null });
    useWorkspace.setState({ activeRepositoryId: 2 });
    tellResult(pull, ended("failed", { error: error("diverged", "Both have new commits.") }));
    expect(useGitAction.getState().action).toBeNull();
    expect(told()).toMatchObject({ text: "Both have new commits.", tone: "attention" });
  });
});

describe("why it failed", () => {
  it("leads to the conflicts when there are some to resolve", () => {
    const { text, action } = explainFailure("Pull", error("operation_in_progress"), true);
    expect(text).toBe("Pull stopped: there are conflicts to resolve.");
    expect(action?.label).toBe("Show conflicts");
    action?.run();
    expect(useWorkspace.getState().unfolded).toBe(LOOSE_END);
  });

  it("names the files that are in the way, as long as there are few", () => {
    const text = (...paths: string[]): string => explainFailure("Pull", error("would_overwrite_changes", "", paths), true).text;
    expect(text("a.ts", "b.ts")).toContain("your uncommitted changes in a.ts and b.ts are in the way");
    expect(text("a.ts", "b.ts", "c.ts")).toContain("in a.ts and 2 other files are in the way");
    expect(text()).toContain("in some files are in the way");
  });

  it("tells a remote that cannot be reached from one that refuses", () => {
    const text = (message: string): string => explainFailure("Fetch", error("git_command_failed", message), true).text;
    expect(text("ssh: Could not resolve hostname x: No such host is known.")).toBe("Fetch failed: the remote cannot be reached.");
    expect(text("fatal: unable to access 'https://x/': Could not resolve host: x")).toBe("Fetch failed: the remote cannot be reached.");
    expect(text("fatal: couldn't find remote ref topic")).toBe("Fetch failed.");
    expect(explainFailure("Fetch", error("authentication_failed"), true).text).toBe("Fetch failed: the remote did not accept your sign-in.");
  });

  it("says why, when there is a sentence for it", () => {
    const stopped = "The merge stopped and waits for you. Git says:\nthe tests are red";
    expect(explainFailure("Pull and merge", error("invalid_request", stopped), true)).toMatchObject({ text: stopped, action: { label: "Details" } });
  });

  it("leads to the details for everything else", () => {
    const { action } = explainFailure("Fetch", null, false);
    expect(action?.label).toBe("Details");
    action?.run();
    expect(usePreferences.getState().activityOpen).toBe(true);
  });
});
