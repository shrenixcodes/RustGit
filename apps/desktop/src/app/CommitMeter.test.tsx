import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { LogCommit, LogPage } from "../services/types";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));

const { CommitMeter } = await import("./CommitMeter");
const { renderWithClient } = await import("../test/renderWithClient");
const { useUi } = await import("../stores/ui");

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
  useUi.setState({ reveal: null });
  log = [{ commits: [ada(0), bo(0), ada(1), ada(2), ada(3), ada(230)], hasMore: false }];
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
/** Where the square of a day is while the present week is the last one. */
const placeOf = (days: number): { clientX: number; clientY: number } => {
  const row: number = (((noon.getDay() - days) % 7) + 7) % 7;
  return { clientX: (29 - Math.floor((days + 6 - noon.getDay()) / 7)) * 8 + 3, clientY: row * 8 + 3 };
};
const pointAt = (element: HTMLElement, days: number): void => void fireEvent.pointerMove(element, placeOf(days));

describe("CommitMeter", () => {
  it("says how many commits a day has, and by which accounts", async () => {
    renderWithClient(<CommitMeter repositoryId={1} />);
    const element = await meter();
    expect(calls("github_commit_author")).toHaveLength(0);
    pointAt(element, 0);
    expect(says(element)).toMatch(/: 2 commits, Ada 1, bo-codes 1$/);
    await waitFor(() => expect(says(element)).toMatch(/: 2 commits, ada-codes 1, bo-codes 1$/));
    // Once per address, by the oldest commit.
    expect(calls("github_commit_author")).toEqual([["github_commit_author", { id: 1, oid: log[0]?.commits.at(-1)?.oid }]]);
    pointAt(element, 1);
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
    pointAt(element, 1);
    await waitFor(() => expect(calls("github_commit_author")).toHaveLength(1));
    expect(says(element)).toMatch(/: 1 commit, Ada$/);
  });

  it("goes to the commits of a day with a click, and nowhere from an empty one", async () => {
    renderWithClient(<CommitMeter repositoryId={1} />);
    const element = await meter();
    fireEvent.click(element, placeOf(20));
    expect(useUi.getState().reveal).toBeNull();
    fireEvent.click(element, placeOf(2));
    const written = log[0]?.commits[3] as LogCommit;
    const reveal = useUi.getState().reveal;
    expect(reveal).toMatchObject({ oid: written.oid, on: "thread" });
    expect(reveal?.day?.start).toBeLessThan(written.authorTime);
    expect(reveal?.day?.end).toBeGreaterThan(written.authorTime);
  });

  it("moves to the weeks before with the wheel, up to the first commit, and back", async () => {
    renderWithClient(<CommitMeter repositoryId={1} />);
    const element = await meter();
    expect(element.getAttribute("aria-label")).toBe("5 commits, last 30 weeks");
    fireEvent.wheel(element, { deltaY: 5_000 });
    expect(element.getAttribute("aria-label")).not.toContain("last 30 weeks");
    fireEvent.pointerMove(element, { clientX: 3, clientY: placeOf(230).clientY });
    expect(says(element)).toMatch(/: 1 commit, Ada$/);
    fireEvent.wheel(element, { deltaX: 5_000 });
    expect(element.getAttribute("aria-label")).toBe("5 commits, last 30 weeks");
  });

  it("fills the weeks that are shown, and reads on only when it is turned back", async () => {
    log = [{ commits: [ada(0), ada(1), ada(2), ada(3), ada(215)], hasMore: true }, { commits: [ada(300)], hasMore: false }];
    renderWithClient(<CommitMeter repositoryId={1} />);
    const element = await meter();
    expect(calls("log_page")).toHaveLength(1);
    pointAt(element, 100);
    expect(says(element)).toMatch(/: no commits$/);
    fireEvent.wheel(element, { deltaY: 25 });
    await waitFor(() => expect(calls("log_page")).toHaveLength(2));
  });

  it("reads what is missing in the weeks that are shown", async () => {
    log = [{ commits: [ada(0), ada(1), ada(4)], hasMore: true }, { commits: [ada(100)], hasMore: false }];
    renderWithClient(<CommitMeter repositoryId={1} />);
    const element = await meter();
    await waitFor(() => expect(calls("log_page")).toHaveLength(2));
    await waitFor(() => expect(element.getAttribute("aria-label")).toBe("4 commits, last 30 weeks"));
  });

  it("goes from day to day with the arrow keys, and to its commits with Enter", async () => {
    renderWithClient(<CommitMeter repositoryId={1} />);
    const element = await meter();
    const now = (): string | null => element.getAttribute("aria-valuenow");
    fireEvent.keyDown(element, { key: "ArrowUp" });
    expect(now()).toBe("-1");
    fireEvent.keyDown(element, { key: "Enter" });
    expect(useUi.getState().reveal?.oid).toBe(log[0]?.commits[2]?.oid);
    fireEvent.keyDown(element, { key: "ArrowLeft" });
    expect(now()).toBe("-8");
    fireEvent.keyDown(element, { key: "Home" });
    expect(Number(now())).toBeLessThanOrEqual(-230);
    fireEvent.keyDown(element, { key: "End" });
    expect(now()).toBe("0");
  });
});
