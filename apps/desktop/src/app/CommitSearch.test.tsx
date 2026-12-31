import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useUi } from "../stores/ui";
import { useWorkspace } from "../stores/workspace";
import { THREAD_ID } from "../thread/focusThread";
import { CommitSearch } from "./CommitSearch";

beforeEach(() => {
  useUi.setState({ search: "", searchFocusRequest: 0, paletteOpen: false });
  useWorkspace.setState({ focus: null });
});
afterEach(cleanup);

/** The field, and a thread with two commits. */
function show(): HTMLElement {
  render(
    <>
      <CommitSearch />
      <div id={THREAD_ID} role="tree" aria-label="Thread" tabIndex={0}>
        <div data-row="commit:aa" />
        <div data-row="commit:bb" />
      </div>
    </>,
  );
  return screen.getByRole("searchbox", { name: "Search commits" });
}

describe("the search for commits", () => {
  it("says what it understands as long as nothing is typed", async () => {
    const field: HTMLElement = show();
    expect(screen.queryByText("author:ada")).toBeNull();
    await userEvent.click(field);
    await userEvent.click(screen.getByText("Words in the message, a commit id, or"));
    expect(document.activeElement).toBe(field);
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(field);
    expect(screen.getByText("author:ada")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /^author:ada/ }));
    expect(useUi.getState().search).toBe("author:");
    expect(document.activeElement).toBe(field);
    expect(screen.queryByText("author:ada")).toBeNull();
  });

  it("goes on to the first commit that was found", async () => {
    const field: HTMLElement = show();
    await userEvent.type(field, "fix{Enter}");
    expect(document.activeElement).toBe(screen.getByRole("tree", { name: "Thread" }));
    expect(useWorkspace.getState().focus).toBe("commit:aa");
  });

  it("ends with Escape, and gives the keyboard back to the thread", async () => {
    const field: HTMLElement = show();
    await userEvent.type(field, "fix{Escape}");
    expect(useUi.getState().search).toBe("");
    expect(document.activeElement).toBe(screen.getByRole("tree", { name: "Thread" }));
    expect(useWorkspace.getState().focus).toBeNull();
  });

  it("takes the keyboard when it is asked for, with what was typed before ready to be replaced", async () => {
    const field = show() as HTMLInputElement;
    await userEvent.type(field, "fix");
    act(() => field.blur());
    act(() => useUi.getState().requestSearchFocus());
    expect(document.activeElement).toBe(field);
    expect(field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0)).toBe("fix");
  });
});
