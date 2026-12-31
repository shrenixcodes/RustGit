import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { THREAD_ID } from "../thread/focusThread";
import { KEYBOARD_HOME, useKeyboardHome } from "./useKeyboardHome";

/** A window with the thread, and a page over it that has two buttons. */
function Window({ page = true, first = true, covered = false }: { page?: boolean; first?: boolean; covered?: boolean }) {
  useKeyboardHome();
  return (
    <>
      <div id={THREAD_ID} role="tree" aria-label="Thread" tabIndex={0} {...KEYBOARD_HOME}>
        <div inert={covered}>
          <button type="button">Review</button>
        </div>
      </div>
      {page && (
        <div role="group" aria-label="Page" tabIndex={-1} {...KEYBOARD_HOME}>
          {first && <button type="button">First</button>}
          <button type="button">Second</button>
        </div>
      )}
    </>
  );
}

const focus = (element: HTMLElement): void => act(() => element.focus());

afterEach(cleanup);

describe("where the keyboard goes when its place disappears", () => {
  it("goes to the area that the place was in", async () => {
    const { rerender } = render(<Window />);
    focus(screen.getByRole("button", { name: "First" }));
    rerender(<Window first={false} />);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("group", { name: "Page" })));
  });

  it("goes to the thread when the area is gone as well", async () => {
    const { rerender } = render(<Window />);
    focus(screen.getByRole("button", { name: "Second" }));
    rerender(<Window page={false} />);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("tree", { name: "Thread" })));
  });

  it("goes to the area around it when something lies over the place", async () => {
    const { rerender } = render(<Window page={false} />);
    focus(screen.getByRole("button", { name: "Review" }));
    rerender(<Window page={false} covered />);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("tree", { name: "Thread" })));
  });

  it("stays where it was put, whatever else disappears", async () => {
    const { rerender } = render(<Window />);
    focus(screen.getByRole("button", { name: "First" }));
    focus(screen.getByRole("button", { name: "Second" }));
    rerender(<Window first={false} />);
    // The observer answers after the current task.
    await act(async () => {});
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Second" }));
  });

  it("falls back to a visible keyboard home when the thread is absent", async () => {
    function StartWindow({ showItem = true, showPage = true }: { showItem?: boolean; showPage?: boolean }) {
      useKeyboardHome();
      return (
        <>
          <main tabIndex={-1} {...KEYBOARD_HOME}>
            {showItem && <button type="button">Repo</button>}
          </main>
          {showPage && (
            <div role="group" aria-label="Page" tabIndex={-1} {...KEYBOARD_HOME}>
              <button type="button">Tab</button>
            </div>
          )}
        </>
      );
    }
    const { rerender } = render(<StartWindow />);
    focus(screen.getByRole("button", { name: "Tab" }));
    rerender(<StartWindow showPage={false} />);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("main")));
    focus(screen.getByRole("button", { name: "Repo" }));
    rerender(<StartWindow showItem={false} showPage={false} />);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("main")));
  });
});
