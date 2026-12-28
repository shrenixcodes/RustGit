import { describe, expect, it } from "vitest";
import { alignTexts, foldSame, linesOf, matchLines, type SideRow } from "./conflictLines";

const letters = (text: string): string[] => [...text];
/** Each row as its cells, with "-" for an empty one and capitals for changed lines. */
const drawn = (rows: readonly SideRow[]): string[] =>
  rows.map((row) => row.cells.map((cell) => (cell === null ? "-" : cell.changed ? cell.text.toUpperCase() : cell.text)).join(" "));

describe("linesOf", () => {
  it("does not count a line break at the end as a line", () => {
    expect(linesOf("a\r\nb\r\n")).toEqual(["a", "b"]);
    expect(linesOf("a\n\n")).toEqual(["a", ""]);
    expect(linesOf("a")).toEqual(["a"]);
    expect(linesOf("")).toEqual([]);
  });
});

describe("matchLines", () => {
  const matched = (a: string, b: string): string => [...matchLines(letters(a), letters(b))].map((at) => (at < 0 ? "." : (b[at] as string))).join("");

  it("finds what stayed", () => {
    expect(matched("abc", "abc")).toBe("abc");
    expect(matched("abc", "axc")).toBe("a.c");
    expect(matched("abcabba", "cbabac")).toHaveLength(7);
    expect(matched("", "abc")).toBe("");
    expect(matched("abc", "")).toBe("...");
    expect(matched("abcdef", "abXYef")).toBe("ab..ef");
  });

  it("keeps the order and never uses a line twice", () => {
    let seed = 7;
    const random = (below: number): number => (seed = (seed * 48271) % 2147483647) % below;
    const text = (): string => Array.from({ length: random(14) }, () => "abcd"[random(4)]).join("");
    /** Length of the longest common part, by the textbook table. */
    const longest = (a: string, b: string): number => {
      const table: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
      for (let i = 1; i <= a.length; i += 1)
        for (let j = 1; j <= b.length; j += 1)
          (table[i] as number[])[j] = a[i - 1] === b[j - 1] ? ((table[i - 1] as number[])[j - 1] as number) + 1 : Math.max((table[i - 1] as number[])[j] as number, (table[i] as number[])[j - 1] as number);
      return (table[a.length] as number[])[b.length] as number;
    };
    for (let round = 0; round < 500; round += 1) {
      const [a, b] = [text(), text()];
      const found: number[] = [...matchLines(letters(a), letters(b))];
      const used: number[] = found.filter((at) => at >= 0);
      expect(used, `${a} ${b}`).toEqual([...new Set(used)].sort((x, y) => x - y));
      found.forEach((at, line) => at >= 0 && expect(b[at]).toBe(a[line]));
      expect(used.length, `${a} ${b}`).toBe(longest(a, b));
    }
  });

  it("gives up on texts that have nothing in common, in time", () => {
    const many = (name: string): string[] => Array.from({ length: 20_000 }, (_, index) => `${name} ${index}`);
    const started: number = performance.now();
    expect(matchLines(["same", ...many("a"), "end"], ["same", ...many("b"), "end"]).filter((at) => at >= 0)).toHaveLength(2);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("alignTexts", () => {
  it("puts equal lines into one row and marks what each side changed", () => {
    // Ours changed b, theirs put x before c and changed d.
    expect(drawn(alignTexts(letters("abcd"), [letters("aoc" + "d"), letters("abxcy")]))).toEqual(["a a a", "B O b", "- - X", "c c c", "D d Y"]);
  });

  it("leaves a hole where a side took lines out", () => {
    expect(drawn(alignTexts(letters("abc"), [letters("ac"), letters("abc")]))).toEqual(["a a a", "B - b", "c c c"]);
  });

  it("counts the lines of every column by itself", () => {
    const rows = alignTexts(["a", "b"], [["new", "a", "b"], ["a"]]);
    expect(rows.map((row) => row.cells.map((cell) => cell?.number ?? 0))).toEqual([
      [0, 1, 0],
      [1, 2, 1],
      [2, 3, 0],
    ]);
  });

  it("marks the words that differ", () => {
    const [row] = alignTexts(["let rate = 10;"], [["let rate = 9;"], ["let rate = 10;"]]);
    const [base, ours, theirs] = row?.cells ?? [];
    expect(ours?.words).toEqual({ start: 11, end: 12 });
    expect(base?.words).toBeNull();
    expect(theirs?.changed).toBe(false);
    // Two texts only: both show it.
    const [pair] = alignTexts(["let rate = 10;"], [["let rate = 9;"]]);
    expect(pair?.cells.map((cell) => cell?.words)).toEqual([
      { start: 11, end: 13 },
      { start: 11, end: 12 },
    ]);
  });
});

describe("foldSame", () => {
  const folds = (reference: string, side: string): string[] =>
    foldSame(alignTexts(letters(reference), [letters(side)]), 2).map((part) => `${part.kind} ${part.rows.map((row) => row.cells[0]?.text ?? "-").join("")}`);

  it("keeps a few lines around a difference", () => {
    expect(folds("abcdefghij", "abcdeXghij")).toEqual(["folded abc", "shown defgh", "folded ij"]);
  });

  it("does not hide a single line", () => {
    expect(folds("abcdefgh", "abcXefgh")).toEqual(["shown abcdef", "folded gh"]);
    expect(folds("abc", "abc")).toEqual(["folded abc"]);
  });
});
