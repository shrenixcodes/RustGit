import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ContextMenu, Menu, type MenuItem } from "./Menu";

const ran = vi.fn();
const items: readonly MenuItem[] = [
  { id: "new", label: "New branch…", disabled: true, run: () => ran("new") },
  { id: "rename", label: "Rename…", run: () => ran("rename") },
  { id: "compare", label: "Compare", group: "With the current branch", run: () => ran("compare") },
  { id: "remove", label: "Remove", destructive: true, run: () => ran("remove") },
];

beforeEach(() => ran.mockReset());
afterEach(cleanup);

/** The item that Enter would run. */
const active = (): string | null | undefined => document.getElementById(screen.getByRole("menu").getAttribute("aria-activedescendant") ?? "")?.textContent;

describe("a menu", () => {
  it("opens with an arrow, moves over what is available and gives the keyboard back", async () => {
    render(<Menu label="More" items={items} trigger="…" />);
    const button: HTMLElement = screen.getByRole("button", { name: "More" });
    act(() => button.focus());
    await userEvent.keyboard("{ArrowDown}");
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(active()).toBe("Rename…");
    await userEvent.keyboard("{ArrowUp}");
    expect(active()).toBe("Remove");
    await userEvent.keyboard("{ArrowDown}");
    expect(active()).toBe("Rename…");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(ran).not.toHaveBeenCalled();
  });

  it("jumps to the next item that starts with a letter, and runs it with Enter", async () => {
    render(<Menu label="More" items={items} trigger="…" />);
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.keyboard("r");
    expect(active()).toBe("Remove");
    await userEvent.keyboard("r");
    expect(active()).toBe("Rename…");
    await userEvent.keyboard("c{Enter}");
    expect(ran.mock.calls).toEqual([["compare"]]);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("does nothing for an item that is not available", async () => {
    render(<Menu label="More" items={items} trigger="…" />);
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "New branch…" }));
    expect(ran).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeTruthy();
  });

  it("closes with a click somewhere else", async () => {
    render(
      <>
        <Menu label="More" items={items} trigger="…" />
        <p>Elsewhere</p>
      </>,
    );
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.pointerDown(screen.getByRole("menu"));
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.pointerDown(screen.getByText("Elsewhere"));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("returns the keyboard before an item takes it", async () => {
    function Place() {
      return <ContextMenu menu={{ label: "Row", items: [{ id: "go", label: "Go", run: () => ran(document.activeElement?.textContent) }], at: { x: 0, y: 0 } }} onClose={() => {}} />;
    }
    const { rerender } = render(<button type="button">Before</button>);
    act(() => screen.getByRole("button", { name: "Before" }).focus());
    rerender(
      <>
        <button type="button">Before</button>
        <Place />
      </>,
    );
    await userEvent.keyboard("{Enter}");
    expect(ran).toHaveBeenCalledWith("Before");
  });
});
