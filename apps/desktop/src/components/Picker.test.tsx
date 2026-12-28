import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Picker, type PickerOption } from "./Picker";

const ran = vi.fn();
const closed = vi.fn();
beforeEach(() => {
  ran.mockReset();
  closed.mockReset();
});
afterEach(cleanup);

function List({ names, start = 0 }: { names: readonly string[]; start?: number }) {
  const [query, setQuery] = useState<string>("");
  const options: PickerOption[] = names
    .filter((name) => name.includes(query))
    .map((name) => ({ id: name, label: name, content: name, group: name.startsWith("origin/") ? "Only on a remote" : undefined, menu: [{ id: "delete", label: "Delete…", run: () => ran(`delete ${name}`) }], run: () => ran(name) }));
  return <Picker label="Branches" placeholder="Find a branch" query={query} onQuery={setQuery} options={options} start={start} empty="No branch has this name." onClose={closed} />;
}
const field = (): HTMLElement => screen.getByRole("combobox", { name: "Branches" });
const active = (): string | null | undefined => document.getElementById(field().getAttribute("aria-activedescendant") ?? "")?.getAttribute("aria-label");

describe("a list with a field to find things in it", () => {
  it("starts where it is told to, and at the best answer once something is typed", async () => {
    render(<List names={["main", "feature", "fix"]} start={1} />);
    expect(document.activeElement).toBe(field());
    expect(active()).toBe("feature");
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    expect(active()).toBe("fix");
    await userEvent.type(field(), "f");
    expect(active()).toBe("feature");
    await userEvent.keyboard("{Enter}");
    expect(ran.mock.calls).toEqual([["feature"]]);
  });

  it("says when nothing was found, and Enter does nothing then", async () => {
    render(<List names={["main"]} />);
    await userEvent.type(field(), "zzz{Enter}");
    expect(screen.getByText("No branch has this name.")).toBeTruthy();
    expect(field().hasAttribute("aria-activedescendant")).toBe(false);
    expect(ran).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    expect(closed).toHaveBeenCalledOnce();
  });

  it("puts a heading above the first one of a group, once", () => {
    render(<List names={["main", "origin/a", "origin/b"]} />);
    expect(screen.getAllByText("Only on a remote")).toHaveLength(1);
    expect(screen.getAllByRole("option")).toHaveLength(3);
  });

  it("offers what else can be done, with the menu key and with a right click", async () => {
    render(<List names={["main", "feature"]} start={1} />);
    fireEvent.keyDown(field(), { key: "F10", shiftKey: true });
    await userEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    expect(ran.mock.calls).toEqual([["delete feature"]]);
    expect(document.activeElement).toBe(field());
    fireEvent.contextMenu(screen.getByRole("option", { name: "main" }));
    expect(screen.getByRole("menu", { name: "main" })).toBeTruthy();
  });

  it("draws only as many as anyone reads, and says how many there are", () => {
    render(<List names={Array.from({ length: 1_250 }, (_, index) => `branch-${index}`)} />);
    expect(screen.getAllByRole("option")).toHaveLength(200);
    expect(screen.getByText("1,050 more. Type to narrow them down.")).toBeTruthy();
  });
});
