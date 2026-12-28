import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChangedFiles, type ChangedFile } from "./ChangedFiles";

const diff = vi.fn((file: ChangedFile) => <p>diff of {file.path}</p>);
const many = (count: number): ChangedFile[] => Array.from({ length: count }, (_, index) => ({ path: `src/part${index}.ts`, kind: "modified", additions: 3, deletions: 1 }));
const index = (): HTMLElement => screen.getByRole("listbox", { name: "Changed files" });
const chosen = (): string | null | undefined => within(index()).getByRole("option", { selected: true }).getAttribute("title");

beforeEach(() => void diff.mockClear());
afterEach(cleanup);

describe("the files of a commit", () => {
  it("lists them by folder, with what happened to each, above all of their diffs", () => {
    render(
      <ChangedFiles
        files={[
          { path: "README.md", kind: "modified", additions: 2, deletions: 1 },
          { path: "src/app.ts", kind: "added", additions: 20, deletions: 0 },
          { path: "src/logo.png", kind: "modified", additions: null, deletions: null },
          { path: "src/new.ts", originalPath: "src/old.ts", kind: "renamed", additions: 0, deletions: 9 },
        ]}
        note="compared with the first parent"
        diff={diff}
      />,
    );
    expect(screen.getByText("4 files: 22 lines added, 10 removed, compared with the first parent")).toBeTruthy();
    expect(within(index()).getAllByRole("group").map((group) => group.getAttribute("aria-label"))).toEqual(["At the top", "src"]);
    expect(within(index()).getAllByRole("option").map((option) => option.getAttribute("aria-label"))).toEqual([
      "README.md, Modified, 2 added, 1 removed",
      "app.ts, Added, 20 added",
      "logo.png, Modified, binary",
      "new.ts, Renamed, 9 removed",
    ]);
    expect(screen.getAllByRole("region").map((part) => part.getAttribute("aria-label"))).toEqual(["README.md", "src/app.ts", "src/logo.png", "src/new.ts"]);
    expect(within(screen.getByRole("region", { name: "src/new.ts" })).getByText("from src/old.ts")).toBeTruthy();
    expect(screen.getByText("diff of src/app.ts")).toBeTruthy();
  });

  it("goes from file to file with a click or the arrow keys", async () => {
    render(<ChangedFiles files={many(4)} diff={diff} />);
    expect(chosen()).toBe("src/part0.ts");
    await userEvent.click(within(index()).getByRole("option", { name: /^part2/ }));
    expect(chosen()).toBe("src/part2.ts");
    fireEvent.keyDown(index(), { key: "ArrowUp" });
    expect(chosen()).toBe("src/part1.ts");
    fireEvent.keyDown(index(), { key: "End" });
    expect(chosen()).toBe("src/part3.ts");
    fireEvent.keyDown(index(), { key: "ArrowDown" });
    expect(chosen()).toBe("src/part3.ts");
    fireEvent.keyDown(index(), { key: "Home" });
    expect(chosen()).toBe("src/part0.ts");
  });

  it("reads only the diffs that are close, and keeps the room of the others", () => {
    render(<ChangedFiles files={many(100)} diff={diff} />);
    const read: string[] = diff.mock.calls.map(([file]) => file.path);
    expect(read).toContain("src/part0.ts");
    expect(read).not.toContain("src/part99.ts");
    const far = screen.getByRole("region", { name: "src/part99.ts" });
    expect(Number.parseFloat((far.lastElementChild as HTMLElement).style.height)).toBeGreaterThan(0);
  });

  it("lists more than 300 files bit by bit", async () => {
    render(<ChangedFiles files={many(301)} diff={diff} />);
    expect(within(index()).getAllByRole("option")).toHaveLength(300);
    await userEvent.click(screen.getAllByRole("button", { name: "Show 1 more file" })[0] as HTMLElement);
    expect(within(index()).getAllByRole("option")).toHaveLength(301);
    expect(screen.queryByRole("button", { name: /more file/ })).toBeNull();
  });

  it("says so when nothing changed", () => {
    render(<ChangedFiles files={[]} diff={diff} />);
    expect(screen.getByText("No files changed")).toBeTruthy();
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});
