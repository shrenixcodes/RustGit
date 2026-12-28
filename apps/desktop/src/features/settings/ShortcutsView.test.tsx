import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SHORTCUT_GROUPS } from "../../app/shortcutReference";
import { filterShortcuts, ShortcutsView } from "./ShortcutsView";

afterEach(cleanup);

describe("the list of shortcuts", () => {
  it("is found by what a shortcut does, or by its keys", () => {
    const found = (query: string): string[] => filterShortcuts(SHORTCUT_GROUPS, query).flatMap((group) => group.entries.map((entry) => entry.action));
    expect(found("")).toHaveLength(SHORTCUT_GROUPS.reduce((sum, group) => sum + group.entries.length, 0));
    expect(found("CTRL+J")).toHaveLength(1);
    expect(found("ctrl+shift+f")).toHaveLength(1);
    expect(found("no such thing")).toEqual([]);
  });

  it("leaves out empty groups and says when there is nothing", async () => {
    render(<ShortcutsView />);
    await userEvent.type(screen.getByRole("searchbox", { name: "Find a shortcut" }), "qqq");
    expect(screen.getByRole("status").textContent).toBe("No shortcut matches “qqq”.");
    expect(screen.queryAllByRole("heading", { level: 2 })).toHaveLength(0);
  });
});
