import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

/** What the window does when somebody closes it, as long as a question stands in the way. */
let answer: (() => void) | null = null;
const closeWindow = vi.fn();
vi.mock("../services/window", () => ({
  onCloseRequest: (ask: () => void) => {
    answer = ask;
    return () => {
      answer = null;
    };
  },
  closeWindow: () => closeWindow(),
}));

const { CloseQuestion, QUIET_MS, WORTH_ASKING_MS } = await import("./CloseQuestion");
const { useActivity } = await import("../stores/activity");

const wait = (milliseconds: number): void => act(() => void vi.advanceTimersByTime(milliseconds));
const start = (id: number, label: string, background = false): void => act(() => useActivity.getState().started(id, label, 1, Date.now(), background));
const finish = (id: number, message: string | null = null): void => act(() => useActivity.getState().finished(id, message === null ? null : { kind: "internal", message }));
/** Somebody presses the X of the window. */
const close = (): void => act(() => answer?.());
const question = () => screen.queryByRole("dialog", { name: "Git is still at work" });

beforeEach(() => {
  vi.useFakeTimers();
  answer = null;
  closeWindow.mockReset();
  useActivity.setState({ operations: [], unseenFailures: 0 });
  render(<CloseQuestion />);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("closing the window", () => {
  it("needs no answer when nothing runs, or only something short or automatic", () => {
    expect(answer).toBeNull();
    start(1, "Stage a.ts");
    wait(WORTH_ASKING_MS - 1);
    finish(1);
    wait(WORTH_ASKING_MS);
    expect(answer).toBeNull();
    start(2, "Fetch all remotes (automatic)", true);
    wait(WORTH_ASKING_MS * 5);
    expect(answer).toBeNull();
  });

  it("waits for what is under way, also for the second half of a sync", () => {
    start(1, "Pull");
    wait(WORTH_ASKING_MS);
    close();
    expect(question()?.textContent).toContain("Pull is not finished. RustGit closes as soon as it is.");
    finish(1);
    start(2, "Push main");
    wait(QUIET_MS * 2);
    expect(closeWindow).not.toHaveBeenCalled();
    expect(question()?.textContent).toContain("Push main is not finished.");
    finish(2);
    wait(QUIET_MS);
    expect(closeWindow).toHaveBeenCalledTimes(1);
  });

  it("closes at once for those who do not want to wait, and not at all for those who changed their mind", () => {
    start(1, "Create commit");
    wait(WORTH_ASKING_MS);
    close();
    const buttons = within(question() as HTMLElement);
    expect(document.activeElement).toBe(buttons.getByRole("button", { name: "Keep open" }));
    fireEvent.click(buttons.getByRole("button", { name: "Keep open" }));
    expect(question()).toBeNull();
    finish(1);
    wait(QUIET_MS * 5);
    expect(closeWindow).not.toHaveBeenCalled();

    start(2, "Create commit");
    wait(WORTH_ASKING_MS);
    close();
    fireEvent.click(within(question() as HTMLElement).getByRole("button", { name: "Close now" }));
    expect(closeWindow).toHaveBeenCalledTimes(1);
  });

  it("stays open after a failure, so that somebody can read it", () => {
    start(1, "Push main");
    wait(WORTH_ASKING_MS);
    close();
    finish(1, "rejected");
    wait(QUIET_MS * 5);
    expect(question()).toBeNull();
    expect(closeWindow).not.toHaveBeenCalled();
  });

  it("still stays open after a failure even when ActivityPanel resets unseenFailures", () => {
    start(1, "Push main");
    wait(WORTH_ASKING_MS);
    close();
    finish(1, "rejected");
    act(() => useActivity.getState().markSeen());
    wait(QUIET_MS * 5);
    expect(question()).toBeNull();
    expect(closeWindow).not.toHaveBeenCalled();
  });

  it("stays open when an operation stops for user input, and closes cleanly when cancelled", () => {
    start(1, "Pull main");
    wait(WORTH_ASKING_MS);
    close();
    act(() => useActivity.getState().finished(1, null, Date.now(), "Conflicts in src/a.ts"));
    wait(QUIET_MS * 5);
    expect(question()).toBeNull();
    expect(closeWindow).not.toHaveBeenCalled();

    start(2, "Fetch");
    wait(WORTH_ASKING_MS);
    close();
    act(() => useActivity.getState().finished(2, { kind: "operation_cancelled", message: "cancelled" }));
    wait(QUIET_MS);
    expect(closeWindow).toHaveBeenCalledTimes(1);
  });
});
