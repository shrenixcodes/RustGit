import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { LogCommit, LogPage } from "../services/types";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));

const { CommitMeter } = await import("./CommitMeter");
const { renderWithClient } = await import("../test/renderWithClient");

const noon: Date = new Date();
noon.setHours(12, 0, 0, 0);
let made = 0;
const commit = (days: number, authorName: string, authorEmail: string): LogCommit => {
  const time: number = new Date(noon.getFullYear(), noon.getMonth(), noon.getDate() - days, 12).getTime() / 1000;
  return { oid: (++made).toString(16).padStart(40, "0"), parents: [], summary: "", authorName, authorEmail, authorTime: time, committerTime: time };
};
const ada = (days: number): LogCommit => commit(days, "Ada", "ada@example.invalid");
const bo = (days: number): LogCommit => commit(days, "Bo", "12+bo-codes@users.noreply.github.com");

let log: LogPage[];
let login: () => string | null;
const calls = (command: string): unknown[] => invokeMock.mock.calls.filter(([name]) => name === command);

beforeEach(() => {
  log = [{ commits: [ada(0), bo(0), ada(1), ada(2), ada(3), ada(40)], hasMore: false }];
  login = () => "ada-codes";
  invokeMock.mockImplementation(async (command: string, args: { skip: number }) => {
    if (command === "log_page") return log[args.skip === 0 ? 0 : 1];
    if (command === "github_commit_author") return login();
    throw { kind: "internal", message: command };
  });
});
afterEach(() => {
  cleanup();
  invokeMock.mockReset();
});

const meter = (): Promise<HTMLElement> => screen.findByRole("slider");
const says = (element: HTMLElement): string => element.getAttribute("aria-valuetext") ?? "";
const pointAt = (element: HTMLElement, slot: number): void => void fireEvent.pointerMove(element, { clientX: slot * 8 + 3 });

describe("CommitMeter", () => {
  it("says how many commits a day has, and by which accounts", async () => {
    renderWithClient(<CommitMeter repositoryId={1} />);
    const element = await meter();
    expect(calls("github_commit_author")).toHaveLength(0);
    pointAt(element, 29);
    expect(says(element)).toMatch(/: 2 commits, Ada, bo-codes$/);
    await waitFor(() => expect(says(element)).toMatch(/: 2 commits, ada-codes, bo-codes$/));
    // Once per address, by the oldest commit.
    expect(calls("github_commit_author")).toEqual([["github_commit_author", { id: 1, oid: log[0]?.commits.at(-1)?.oid }]]);
    pointAt(element, 28);
    expect(says(element)).toMatch(/: 1 commit, ada-codes$/);
    pointAt(element, 20);
    expect(says(element)).toMatch(/: no commits$/);
  });

  it("keeps the names of the commits when GitHub cannot be asked", async () => {
    login = () => {
      throw { kind: "internal", message: "offline" };
    };
    renderWithClient(<CommitMeter repositoryId={1} />);
    const element = await meter();
    pointAt(element, 28);
    await waitFor(() => expect(calls("github_commit_author")).toHaveLength(1));
    expect(says(element)).toMatch(/: 1 commit, Ada$/);
  });

  it("moves to the days before with the wheel, up to the first commit, and back", async () => {
    renderWithClient(<CommitMeter repositoryId={1} />);
    const element = await meter();
    expect(element.getAttribute("aria-label")).toBe("5 commits, last 30 days");
    pointAt(element, 0);
    expect(says(element)).toMatch(/: no commits$/);
    fireEvent.wheel(element, { deltaY: 5_000, clientX: 3 });
    expect(says(element)).toMatch(/: 1 commit, Ada$/);
    expect(element.getAttribute("aria-label")).toMatch(/^1 /);
    fireEvent.wheel(element, { deltaX: 5_000 });
    expect(element.getAttribute("aria-label")).toBe("5 commits, last 30 days");
  });

  it("reads more of the history only when somebody goes there", async () => {
    log = [{ commits: [ada(0), ada(1), ada(2), ada(3), ada(4)], hasMore: true }, { commits: [ada(35)], hasMore: false }];
    renderWithClient(<CommitMeter repositoryId={1} />);
    const element = await meter();
    pointAt(element, 0);
    expect(says(element)).toMatch(/not read yet$/);
    expect(calls("log_page")).toHaveLength(1);
    fireEvent.wheel(element, { deltaY: 25, clientX: 3 });
    await waitFor(() => expect(calls("log_page")).toHaveLength(2));
    await waitFor(() => expect(says(element)).toMatch(/: no commits$/));
  });

  it("goes from day to day with the arrow keys", async () => {
    renderWithClient(<CommitMeter repositoryId={1} />);
    const element = await meter();
    fireEvent.keyDown(element, { key: "ArrowLeft" });
    expect(element.getAttribute("aria-valuenow")).toBe("-1");
    fireEvent.keyDown(element, { key: "Home" });
    expect(element.getAttribute("aria-valuenow")).toBe("-40");
    expect(says(element)).toMatch(/: 1 commit, Ada$/);
    fireEvent.keyDown(element, { key: "End" });
    expect(element.getAttribute("aria-valuenow")).toBe("0");
  });
});
