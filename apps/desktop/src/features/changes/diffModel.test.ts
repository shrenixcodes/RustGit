import { describe, expect, it } from "vitest";
import type { DiffLine, FileDiff } from "../../services/types";
import { buildCanvasRows, changedRange, pairChanges } from "./diffModel";

// Test fixtures only; production diffs come from `file_diff`.
function line(kind: DiffLine["kind"], content: string): DiffLine {
  return { kind, content, oldLine: kind === "add" ? null : 1, newLine: kind === "delete" ? null : 1, noNewlineAtEnd: false };
}

function diff(side: "staged" | "unstaged", lines: DiffLine[], extra: Partial<FileDiff> = {}): FileDiff {
  return {
    path: "src/lib.rs",
    originalPath: null,
    side,
    status: "modified",
    binary: false,
    tooLarge: false,
    hunks: [{ id: "h1", header: "@@ -1,3 +1,3 @@", oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines }],
    added: lines.filter((l) => l.kind === "add").length,
    deleted: lines.filter((l) => l.kind === "delete").length,
    ...extra,
  };
}

describe("changedRange", () => {
  it("marks whole words, not the letters that happen to differ", () => {
    const [old, now] = changedRange("const row = await findRow();", "const cow = await findRow();") ?? [];
    expect([old, now]).toEqual([
      { start: 6, end: 9 },
      { start: 6, end: 9 },
    ]);
    // "settle" became "settlement": the word is another one.
    expect(changedRange("call(settle)", "call(settlement)")).toEqual([
      { start: 5, end: 11 },
      { start: 5, end: 15 },
    ]);
    expect(changedRange("rate = 9", "rate = 19")).toEqual([
      { start: 7, end: 8 },
      { start: 7, end: 9 },
    ]);
  });

  it("finds the differing middle of two lines", () => {
    expect(changedRange("let x = 1;", "let x = 42;")).toEqual([
      { start: 8, end: 9 },
      { start: 8, end: 10 },
    ]);
  });

  it("returns null for identical or entirely different lines", () => {
    expect(changedRange("same", "same")).toBeNull();
    expect(changedRange("abc", "xyz")).toBeNull();
  });
});

describe("pairChanges", () => {
  it("pairs each deletion run with the following addition run", () => {
    const lines: DiffLine[] = [line("context", "a"), line("delete", "b"), line("delete", "c"), line("add", "B"), line("context", "d")];
    const pairs = pairChanges(lines);
    expect(pairs.get(1)).toBe(3);
    expect(pairs.get(3)).toBe(1);
    expect(pairs.has(2)).toBe(false);
  });
});

describe("buildCanvasRows", () => {
  it("returns the same rows for a diff that did not change", () => {
    const shown: FileDiff = diff("staged", [line("add", "x")]);
    expect(buildCanvasRows([shown], "unified")[2]).toBe(buildCanvasRows([shown, diff("unstaged", [line("add", "y")])], "unified")[2]);
    expect(buildCanvasRows([shown], "split")[2]?.kind).toBe("split");
  });

  const lines: DiffLine[] = [line("context", "fn a() {}"), line("delete", "let x = 1;"), line("add", "let x = 2;"), line("add", "let y = 3;")];

  it("lays out staged then not-staged sections with hunks and word ranges", () => {
    const rows = buildCanvasRows([diff("staged", lines), diff("unstaged", lines)], "unified");
    expect(rows.map((row) => row.kind)).toEqual([
      "section", "hunk", "line", "line", "line", "line",
      "section", "hunk", "line", "line", "line", "line",
    ]);
    const added = rows[4];
    expect(added?.kind === "line" && added.words).toEqual({ start: 8, end: 9 });
    const unpaired = rows[5];
    expect(unpaired?.kind === "line" && unpaired.words).toBeNull();
  });

  it("aligns deletions and additions side by side in split layout", () => {
    const rows = buildCanvasRows([diff("unstaged", lines)], "split").filter((row) => row.kind === "split");
    expect(rows).toHaveLength(3);
    const changed = rows[1];
    expect(changed?.kind === "split" && [changed.left?.line.content, changed.right?.line.content]).toEqual(["let x = 1;", "let x = 2;"]);
    const onlyAdded = rows[2];
    expect(onlyAdded?.kind === "split" && [onlyAdded.left, onlyAdded.right?.line.content]).toEqual([null, "let y = 3;"]);
  });

  it("keeps word ranges aligned across unequal change runs and unpaired lines", () => {
    const shown = diff("unstaged", [
      line("add", "intro"), line("delete", "let café = 1;"), line("delete", "remove"),
      line("add", "let café = 200;"), line("context", "end"), line("delete", "tail"),
    ]);
    const rows = buildCanvasRows([shown], "split").filter((row) => row.kind === "split");
    expect(rows.map(({ left, right }) => [left?.lineIndex, right?.lineIndex])).toEqual([
      [undefined, 0], [1, 3], [2, undefined], [4, 4], [5, undefined],
    ]);
    const unified = buildCanvasRows([shown], "unified").filter((row) => row.kind === "line");
    expect(unified.map((row) => row.words)).toEqual([null, { start: 11, end: 12 }, null, { start: 11, end: 14 }, null, null]);
    expect(rows[1]?.left?.words).toEqual(unified[1]?.words);
    expect(rows[1]?.right?.words).toEqual(unified[3]?.words);
  });

  it("gives a file that is new or gone the whole width", () => {
    const oneSided = (kind: "add" | "delete"): FileDiff =>
      diff("unstaged", [line(kind, "one"), line(kind, "two")], {
        hunks: [{ id: "h1", header: "@@", oldStart: 0, oldLines: kind === "add" ? 0 : 2, newStart: 0, newLines: kind === "add" ? 2 : 0, lines: [line(kind, "one"), line(kind, "two")] }],
      });
    for (const kind of ["add", "delete"] as const) {
      expect(buildCanvasRows([oneSided(kind)], "split").map((row) => row.kind)).toEqual(["section", "hunk", "line", "line"]);
    }
  });

  it("explains binary and oversized diffs instead of showing lines", () => {
    const rows = buildCanvasRows(
      [diff("staged", [], { binary: true, hunks: [] }), diff("unstaged", [], { tooLarge: true, hunks: [] })],
      "unified",
    );
    expect(rows.filter((row) => row.kind === "note").map((row) => row.kind === "note" && row.text)).toEqual([
      "This is a binary file, so there are no lines to compare.",
      "This diff is larger than 2 MB or 20,000 lines and is not shown.",
    ]);
  });
});
