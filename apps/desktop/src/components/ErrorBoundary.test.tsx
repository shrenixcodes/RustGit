import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ErrorBoundary } from "./ErrorBoundary";

let broken: boolean;
function Part() {
  if (broken) throw new RangeError("Invalid time value");
  return <p>fine</p>;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ErrorBoundary", () => {
  it("keeps the rest of the window and offers to try again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    broken = true;
    render(
      <>
        <p>the rest</p>
        <ErrorBoundary
          fallback={(error, retry) => (
            <button type="button" onClick={retry}>
              {error.message}
            </button>
          )}
        >
          <Part />
        </ErrorBoundary>
      </>,
    );
    expect(screen.getByText("the rest")).toBeTruthy();
    broken = false;
    await userEvent.click(screen.getByRole("button", { name: "Invalid time value" }));
    expect(screen.getByText("fine")).toBeTruthy();
  });
});
