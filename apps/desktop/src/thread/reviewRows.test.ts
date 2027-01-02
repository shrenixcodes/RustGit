import { describe, expect, it } from "vitest";
import type { ChangeTotals, DiffHunk, FileDiff, FileStatus, WorkingDiffSide } from "../services/types";
import { buildReviewRows, countsByPath, inOrder, rowHeight, type FileDiffs, type ReviewRow } from "./reviewRows";

const file = (path: string, extra: Partial<FileStatus> = {}): FileStatus => ({ path, originalPath: null, staged: null, unstaged: "modified", conflicted: false, ...extra });
const hunk: DiffHunk = {
  id: "h",
  header: "@@ -1 +1 @@",
  oldStart: 1,
  oldLines: 1,
  newStart: 1,
  newLines: 1,
  lines: [
    { kind: "delete", content: "a", oldLine: 1, newLine: null, noNewlineAtEnd: false },
    { kind: "add", content: "x".repeat(50), oldLine: null, newLine: 1, noNewlineAtEnd: false },
  ],
};
const diff = (path: string, side: WorkingDiffSide, extra: Partial<FileDiff> = {}): FileDiff => ({ path, originalPath: null, side, status: "modified", binary: false, tooLarge: false, added: 1, deleted: 1, hunks: [hunk], ...extra });
const read = (...diffs: FileDiff[]): FileDiffs => ({ diffs, loading: false, error: null, held: false });
const build = (files: FileStatus[], open: string[], diffs: Record<string, FileDiffs> = {}): ReviewRow[] =>
  buildReviewRows({ files, open: new Set(open), layout: "unified", diffs: new Map(Object.entries(diffs)), folders: new Map() });
const outline = (rows: ReviewRow[]): string => rows.map((row) => (row.kind === "file" ? row.file.path : row.kind === "code" ? row.row.kind : row.kind)).join(" ");

describe("buildReviewRows", () => {
  it("names the groups only when there is more than one", () => {
    expect(outline(build([file("a"), file("b")], []))).toBe("a b");
    expect(outline(build([file("a"), file("n", { unstaged: "untracked" }), file("c", { conflicted: true })], []))).toBe("group c group a group n");
  });

  it("lists files by folder, as the index beside them does", () => {
    const files = ["src/app.ts", "src/http/routes.ts", "src/main.ts", "README.md"].map((path) => file(path));
    expect(inOrder([...files, file("zzz", { conflicted: true }), file("a.new", { unstaged: "untracked" })]).map(({ path }) => path)).toEqual([
      "zzz",
      "src/app.ts",
      "src/main.ts",
      "src/http/routes.ts",
      "README.md",
      "a.new",
    ]);
  });

  it("adds up the lines of both sides of a file", () => {
    const totals = (...files: ChangeTotals["files"]): ChangeTotals => ({ files, added: 0, deleted: 0 }) as ChangeTotals;
    const counts = countsByPath([totals({ path: "a", added: 3, deleted: 1 }, { path: "logo.png", added: null, deleted: null }), undefined, totals({ path: "a", added: 2, deleted: 0 })]);
    expect(Object.fromEntries(counts)).toEqual({ a: { added: 5, removed: 1 }, "logo.png": { added: null, removed: null } });
  });

  it("puts a heading above each side only when a file has both", () => {
    expect(outline(build([file("a")], ["a"], { a: read(diff("a", "unstaged")) }))).toBe("a hunk line line gap");
    expect(outline(build([file("a", { staged: "modified" })], ["a"], { a: read(diff("a", "staged"), diff("a", "unstaged")) }))).toBe("a side hunk line line side hunk line line gap");
  });

  it("marks the first row of each block of code", () => {
    const code = build([file("a")], ["a"], { a: read(diff("a", "unstaged")) }).filter((row) => row.kind === "code");
    expect(code.map((row) => row.first)).toEqual([true, false, false]);
  });

  it("aligns line numbers across a deletion on one side and an insertion on the other", () => {
    const removed = diff("a", "staged", { hunks: [{ ...hunk, newLines: 0, lines: hunk.lines.slice(0, 1) }] });
    const added = diff("a", "unstaged", { hunks: [{ ...hunk, oldLines: 0, lines: hunk.lines.slice(1) }] });
    const numbers = (...diffs: FileDiff[]) => build([file("a", { staged: "modified" })], ["a"], { a: read(...diffs) })
      .flatMap((row) => row.kind === "code" ? [row.numbers] : []);
    expect(numbers(removed)).toEqual(["old", "old"]);
    expect(numbers(added)).toEqual(["new", "new"]);
    expect(numbers(removed, added)).toEqual(["both", "both", "both", "both"]);
  });

  it("counts the hunks of both sides of a file", () => {
    const rows = build([file("a", { staged: "modified" })], ["a"], { a: read(diff("a", "staged"), diff("a", "unstaged", { hunks: [hunk, { ...hunk, newStart: 9, oldStart: 9 }] })) });
    const hunks = rows.filter((row) => row.kind === "code" && row.row.kind === "hunk");
    expect(hunks.map((row) => row.kind === "code" && [row.position, row.setSize])).toEqual([[1, 3], [2, 3], [3, 3]]);
  });

  it("shows the side that could be read when the other one failed", () => {
    const rows = build([file("a", { staged: "modified" })], ["a"], { a: { diffs: [diff("a", "unstaged")], loading: false, error: "locked", held: false } });
    expect(outline(rows)).toBe("a side hunk line line message gap");
    expect(rows.find((row) => row.kind === "message")?.text).toBe("Could not read the other side of the diff: locked");
  });

  it("does not open a file with conflicts here", () => {
    expect(outline(build([file("c", { conflicted: true })], ["c"]))).toBe("c");
  });
});

describe("rowHeight", () => {
  it("gives a line that wraps room for all of it", () => {
    const [, , , long] = build([file("a")], ["a"], { a: read(diff("a", "unstaged")) });
    expect(rowHeight(long as ReviewRow, "quiet", { unified: 100, split: 40 })).toBe(24);
    expect(rowHeight(long as ReviewRow, "quiet", { unified: 20, split: 10 })).toBe(72);
    expect(rowHeight(long as ReviewRow, "deep", { unified: 20, split: 10 })).toBe(60);
  });
});
