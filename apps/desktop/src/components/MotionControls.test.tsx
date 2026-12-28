import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SegmentedControl } from "./SegmentedControl";
import { Menu } from "./Menu";
import { ProgressSquares } from "../app/ProgressSquares";

afterEach(cleanup);

describe("motion & interactive primitives", () => {
  it("moves selection along SegmentedControl with arrow keys", () => {
    const onChange = vi.fn();
    render(
      <SegmentedControl
        label="View"
        options={[
          { value: "thread", label: "Thread" },
          { value: "map", label: "Map" },
        ]}
        value="thread"
        onChange={onChange}
      />,
    );
    const thread = screen.getByRole("radio", { name: "Thread" });
    fireEvent.keyDown(thread, { key: "ArrowRight" });
    expect(onChange).toHaveBeenCalledWith("map");
  });

  it("opens Menu with popover animation classes and selects items", () => {
    const run = vi.fn();
    render(
      <Menu
        label="Actions"
        trigger={<span>Open</span>}
        align="end"
        items={[{ id: "one", label: "First action", run }]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Actions" }));
    const menu = screen.getByRole("menu", { name: "Actions" });
    expect(menu.closest(".rg-popover-anim")).not.toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "First action" }));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("lights squares with what Git counts, and says that nothing is counted yet", () => {
    const { rerender } = render(<ProgressSquares work={{ label: "Fetch origin", phase: "counting", progress: null }} />);
    const bar = screen.getByRole("progressbar", { name: "Fetch origin" });
    expect(bar.getAttribute("aria-valuenow")).toBeNull();
    expect(bar.querySelector(".rg-run")).not.toBeNull();

    rerender(<ProgressSquares work={{ label: "Fetch origin", phase: "receiving", progress: { current: 5, total: 10 } }} />);
    expect(bar.getAttribute("aria-valuenow")).toBe("5");
    expect(bar.querySelector(".rg-run")).toBeNull();
    expect(bar.querySelector<HTMLElement>(".rg-done")?.style.getPropertyValue("--rg-done")).toBe("50%");
  });
});
