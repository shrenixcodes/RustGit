import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));

const { CommandPalette, fuzzyScore } = await import("./CommandPalette");
const { renderWithClient } = await import("../test/renderWithClient");
const { useWorkspace } = await import("../stores/workspace");
const { usePreferences } = await import("../stores/preferences");
const { useUi } = await import("../stores/ui");

const feature = "f".repeat(40);

beforeEach(() => {
  usePreferences.setState({ zoom: "thread" });
  useUi.setState({ paletteOpen: true, sheet: null, switcher: null, search: "", reveal: null });
  useWorkspace.setState({ activeRepositoryId: 1, activeRepositoryPath: "D:/a", focus: null, unfolded: null });
  invokeMock.mockImplementation(async (command: string) => {
    switch (command) {
      case "list_repositories":
        return [
          { id: 1, name: "alpha", path: "D:/a", pinned: false, addedAt: 1, lastOpenedAt: 1 },
          { id: 2, name: "beta", path: "D:/b", pinned: false, addedAt: 1, lastOpenedAt: 1 },
        ];
      case "list_refs":
        return {
          head: { kind: "branch", name: "main" },
          refs: [{ fullName: "refs/heads/feature", shortName: "feature", kind: "local", oid: feature, upstream: null, ahead: null, behind: null, upstreamGone: false, lastCommitTime: 0, lastCommitSummary: "" }],
        };
      case "repository_status":
        return { branch: { head: "main", oid: "a".repeat(40), upstream: "origin/main", ahead: 2, behind: 0 }, files: [], inProgress: "none" };
      case "list_remotes":
        return [{ name: "origin", fetchUrl: "https://example.com/a.git", pushUrl: "https://example.com/a.git" }];
      default:
        throw { kind: "internal", message: command };
    }
  });
});

afterEach(() => {
  cleanup();
  invokeMock.mockReset();
});

const field = () => screen.getByRole("combobox", { name: "Commands" });

describe("fuzzyScore", () => {
  it("matches subsequences and prefers word starts", () => {
    expect(fuzzyScore("Show the branch map", "bm")).not.toBeNull();
    expect(fuzzyScore("Show the branch map", "xyz")).toBeNull();
    expect(fuzzyScore("Settings", "set")).toBeGreaterThan(fuzzyScore("Reset view", "set") ?? Infinity);
  });
});

describe("CommandPalette", () => {
  it("narrows the commands down and runs the best one with Enter", async () => {
    renderWithClient(<CommandPalette />);
    await screen.findByRole("option", { name: /^Map:/ });
    await userEvent.type(field(), "map");
    expect(screen.getAllByRole("option")[0]?.textContent).toContain("Map: branches, tags and merges");
    await userEvent.keyboard("{Enter}");
    expect(usePreferences.getState().zoom).toBe("map");
    expect(useUi.getState().paletteOpen).toBe(false);
  });

  it("keeps the highlighted command in sight", async () => {
    const scrolled: string[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.textContent ?? "");
    };
    try {
      renderWithClient(<CommandPalette />);
      field().focus();
      await userEvent.keyboard("{ArrowDown}{ArrowDown}");
      expect(scrolled).toHaveLength(2);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it("offers other repositories at once, and branches by their name", async () => {
    renderWithClient(<CommandPalette />);
    expect(await screen.findByRole("option", { name: "Open beta" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Open alpha" })).toBeNull();
    // There may be thousands of branches.
    expect(screen.queryByRole("option", { name: /feature/ })).toBeNull();
    await userEvent.type(field(), "feature");
    await userEvent.click(await screen.findByRole("option", { name: "Show feature on the map" }));
    expect(useUi.getState().reveal).toEqual({ oid: feature, on: "map" });
  });

  it("offers to pull and push only what follows a remote branch", async () => {
    renderWithClient(<CommandPalette />);
    expect(await screen.findByRole("option", { name: "Push" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /^Publish/ })).toBeNull();
  });

  it("searches the commits for what is no command", async () => {
    renderWithClient(<CommandPalette />);
    await userEvent.type(field(), "zebra crossing");
    const options = screen.getAllByRole("option");
    expect(within(options.at(-1) as HTMLElement).getByText("Search commits for “zebra crossing”")).toBeTruthy();
    await userEvent.click(options.at(-1) as HTMLElement);
    expect(useUi.getState().search).toBe("zebra crossing");
  });

  it("takes what looks like a commit id for one", async () => {
    renderWithClient(<CommandPalette />);
    await userEvent.type(field(), "deadbee{Enter}");
    expect(useUi.getState().search).toBe("deadbee");
  });
});
