import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { notify, useNotices } from "../stores/notices";
import { NOTICE_MS, NOTICE_WITH_BUTTON_MS, NoticeRegion } from "./NoticeRegion";

beforeEach(() => {
  vi.useFakeTimers();
  useNotices.setState({ notice: null });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const wait = (milliseconds: number): void => act(() => void vi.advanceTimersByTime(milliseconds));

describe("messages about what just happened", () => {
  it("are said in a region that is always there, and go after a while", () => {
    render(<NoticeRegion />);
    const region: HTMLElement = screen.getByRole("status");
    act(() => notify("Fetched."));
    expect(region.textContent).toContain("Fetched.");
    wait(NOTICE_MS - 1);
    expect(region.textContent).toContain("Fetched.");
    wait(1);
    expect(region.textContent).toBe("");
  });

  it("stay as long as the pointer or the keyboard is on them", () => {
    render(<NoticeRegion />);
    act(() => notify("Switched to main.", { action: { label: "Show stashes", run: () => {} } }));
    const pill = screen.getByText("Switched to main.").parentElement as HTMLElement;
    fireEvent.pointerEnter(pill);
    wait(NOTICE_MS * 3);
    expect(screen.queryByText("Switched to main.")).not.toBeNull();
    fireEvent.pointerLeave(pill);
    act(() => screen.getByRole("button", { name: "Show stashes" }).focus());
    wait(NOTICE_MS * 3);
    expect(screen.queryByText("Switched to main.")).not.toBeNull();
    act(() => screen.getByRole("button", { name: "Show stashes" }).blur());
    wait(NOTICE_WITH_BUTTON_MS - 1);
    expect(screen.queryByText("Switched to main.")).not.toBeNull();
    wait(1);
    expect(screen.queryByText("Switched to main.")).toBeNull();
  });

  it("stay until they are answered when they need an answer", () => {
    render(<NoticeRegion />);
    act(() => notify("Push failed.", { tone: "attention" }));
    wait(NOTICE_MS * 10);
    fireEvent.click(screen.getByRole("button", { name: "Close this message" }));
    expect(screen.queryByText("Push failed.")).toBeNull();
  });

  it("make room for the next one, which has its own time", () => {
    render(<NoticeRegion />);
    act(() => notify("Fetched."));
    wait(NOTICE_MS - 1);
    act(() => notify("Pulled."));
    expect(screen.queryByText("Fetched.")).toBeNull();
    wait(NOTICE_MS - 1);
    expect(screen.queryByText("Pulled.")).not.toBeNull();
  });

  it("close before their button does what it says, so that it can say something new", () => {
    render(<NoticeRegion />);
    act(() => notify("a.ts is resolved.", { action: { label: "Undo", run: () => notify("Opened again.") } }));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByRole("status").textContent).toContain("Opened again.");
  });
});
