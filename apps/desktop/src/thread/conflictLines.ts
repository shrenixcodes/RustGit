import { changedRange, type WordRange } from "../features/changes/diffModel";
import { plainBreaks } from "./conflicts";

/** The lines of a text without their line breaks. A break at the very end starts no further line. */
export function linesOf(text: string): string[] {
  const lines: string[] = plainBreaks(text).split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** Texts that differ in more lines than this are shown as changed throughout: finding the few common ones would take too long. */
const MOST_EDITS = 1_200;

/** For every line of `before`, the line of `after` that is the same one, or -1 (Myers' difference algorithm). */
export function matchLines(before: readonly string[], after: readonly string[]): Int32Array {
  const match: Int32Array = new Int32Array(before.length).fill(-1);
  const shared: number = Math.min(before.length, after.length);
  let head = 0;
  while (head < shared && before[head] === after[head]) match[head] = head++;
  let tail = 0;
  while (tail < shared - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) {
    tail += 1;
    match[before.length - tail] = after.length - tail;
  }
  const width: number = before.length - head - tail;
  const height: number = after.length - head - tail;
  if (width === 0 || height === 0) return match;

  const most: number = Math.min(width + height, MOST_EDITS);
  const middle: number = most + 1;
  /** How far down each diagonal the comparison has come with the edits so far. */
  const reach: Int32Array = new Int32Array(2 * most + 3);
  const steps: Int32Array[] = [];
  const goesDown = (from: Int32Array, centre: number, edits: number, k: number): boolean =>
    k === -edits || (k !== edits && (from[centre + k - 1] as number) < (from[centre + k + 1] as number));
  for (let edits = 0; edits <= most; edits += 1) {
    steps.push(reach.slice(middle - edits - 1, middle + edits + 2));
    for (let k = -edits; k <= edits; k += 2) {
      let x: number = goesDown(reach, middle, edits, k) ? (reach[middle + k + 1] as number) : (reach[middle + k - 1] as number) + 1;
      let y: number = x - k;
      while (x < width && y < height && before[head + x] === after[head + y]) {
        x += 1;
        y += 1;
      }
      reach[middle + k] = x;
      if (x < width || y < height) continue;
      // Both texts are used up: walk back and note the lines they share.
      for (let back: number = edits; back >= 0; back -= 1) {
        const from = steps[back] as Int32Array;
        const diagonal: number = x - y;
        const previous: number = goesDown(from, back + 1, back, diagonal) ? diagonal + 1 : diagonal - 1;
        const startX: number = from[back + 1 + previous] as number;
        const startY: number = startX - previous;
        while (x > startX && y > startY && x > 0 && y > 0) {
          x -= 1;
          y -= 1;
          match[head + x] = head + y;
        }
        x = startX;
        y = startY;
      }
      return match;
    }
  }
  return match;
}

/** One line in its column. */
export interface SideLine {
  /** Counted from 1 in its own text. */
  number: number;
  text: string;
  /** Not in the text it is compared with. */
  changed: boolean;
  words: WordRange | null;
}

export interface SideRow {
  /** The same line in every column. */
  same: boolean;
  /** The text compared with first, then the sides; null where a column has no line here. */
  cells: ReadonlyArray<SideLine | null>;
}

/**
 * Puts texts beside each other: lines that are the same in all of them share
 * a row, and between those every column goes on from the top. The first text
 * is the one the others are compared with.
 */
export function alignTexts(reference: readonly string[], sides: ReadonlyArray<readonly string[]>): SideRow[] {
  const matches: Int32Array[] = sides.map((side) => matchLines(reference, side));
  const known: Array<ReadonlySet<number>> = matches.map((match) => new Set(match));
  const columns: ReadonlyArray<readonly string[]> = [reference, ...sides];
  const rows: SideRow[] = [];
  /** The next line of every column. */
  const next: number[] = columns.map(() => 0);

  const isChanged = (column: number, line: number): boolean =>
    column === 0 ? matches.some((match) => match[line] === -1) : known[column - 1]?.has(line) !== true;

  const upTo = (ends: readonly number[]): void => {
    const height: number = Math.max(...ends.map((end, column) => end - (next[column] as number)));
    for (let row = 0; row < height; row += 1) {
      const at: Array<number | null> = ends.map((end, column) => ((next[column] as number) + row < end ? (next[column] as number) + row : null));
      const texts: Array<string | null> = at.map((line, column) => (line === null ? null : ((columns[column] as readonly string[])[line] as string)));
      rows.push({
        same: false,
        cells: at.map((line, column) => {
          if (line === null) return null;
          const text = texts[column] as string;
          const changed: boolean = isChanged(column, line);
          // With one side, the text it is compared with shows what became of its words as well.
          const other: string | null | undefined = column > 0 ? texts[0] : sides.length === 1 ? texts[1] : null;
          const ranges = changed && other !== null && other !== undefined && isChanged(column > 0 ? 0 : 1, at[column > 0 ? 0 : 1] as number) ? changedRange(other, text) : null;
          return { number: line + 1, text, changed, words: ranges?.[1] ?? null };
        }),
      });
    }
    ends.forEach((end, column) => (next[column] = end));
  };

  for (let line = 0; line < reference.length; line += 1) {
    const ends: number[] = [line, ...matches.map((match) => match[line] as number)];
    if (ends.includes(-1)) continue;
    upTo(ends);
    rows.push({ same: true, cells: ends.map((at) => ({ number: at + 1, text: reference[line] as string, changed: false, words: null })) });
    ends.forEach((end, column) => (next[column] = end + 1));
  }
  upTo(columns.map((column) => column.length));
  return rows;
}

/** Rows in the order they are read; long stretches in which nothing differs are put aside. */
export type SidePart = { kind: "shown" | "folded"; rows: readonly SideRow[] };

/** Unchanged lines shown around a conflict or difference; the rest is folded. */
export const CONTEXT_LINES = 3;

export type SideName = "ours" | "base" | "theirs";

/** Column metadata produced by `buildSideComparison`. */
export interface ComparisonColumn {
  side: SideName;
  cell: number | null;
  lines: readonly string[];
}

/**
 * Aligns `ours` and `theirs` (with `base` when available) into rows and columns.
 * Unchanged stretches are folded by default unless `fold: false` is passed.
 */
export function buildSideComparison(
  { ours, theirs, base }: { ours: string; theirs: string; base: string | null },
  options: { fold?: boolean; context?: number } = {},
): { parts: SidePart[]; columns: ComparisonColumn[] } {
  const oursLines: string[] = linesOf(ours);
  const theirsLines: string[] = linesOf(theirs);
  const fold: boolean = options.fold ?? true;
  const context: number = options.context ?? CONTEXT_LINES;
  if (base === null) {
    const rows: SideRow[] = alignTexts(oursLines, [theirsLines]);
    return {
      parts: fold ? foldSame(rows, context) : [{ kind: "shown", rows }],
      columns: [
        { side: "ours", cell: 0, lines: oursLines },
        { side: "theirs", cell: 1, lines: theirsLines },
      ],
    };
  }
  const baseLines: string[] = linesOf(base);
  const rows: SideRow[] = alignTexts(baseLines, [oursLines, theirsLines]);
  return {
    parts: fold ? foldSame(rows, context) : [{ kind: "shown", rows }],
    columns: [
      { side: "ours", cell: 1, lines: oursLines },
      { side: "base", cell: 0, lines: baseLines },
      { side: "theirs", cell: 2, lines: theirsLines },
    ],
  };
}

/** Aligns the surviving side of a delete/modify conflict against the common base. */
export function buildDeletedComparison(base: string, kept: "ours" | "theirs", text: string): { parts: SidePart[]; columns: ComparisonColumn[] } {
  const before: string[] = linesOf(base);
  const after: string[] = linesOf(text);
  return {
    parts: foldSame(alignTexts(before, [after]), CONTEXT_LINES),
    columns: [
      { side: "base", cell: 0, lines: before },
      { side: kept, cell: 1, lines: after },
    ],
  };
}

/** `context` rows stay around everything that differs. */
export function foldSame(rows: readonly SideRow[], context: number): SidePart[] {
  const parts: SidePart[] = [];
  let shown: SideRow[] = [];
  for (let start = 0; start < rows.length; ) {
    if (rows[start]?.same !== true) {
      shown.push(rows[start++] as SideRow);
      continue;
    }
    let end: number = start;
    while (rows[end]?.same === true) end += 1;
    const before: number = start === 0 ? 0 : context;
    const after: number = end === rows.length ? 0 : context;
    // A single line takes no more room than the button that would hide it.
    if (end - start - before - after <= 1) shown.push(...rows.slice(start, end));
    else {
      shown.push(...rows.slice(start, start + before));
      if (shown.length > 0) parts.push({ kind: "shown", rows: shown });
      parts.push({ kind: "folded", rows: rows.slice(start + before, end - after) });
      shown = rows.slice(end - after, end);
    }
    start = end;
  }
  if (shown.length > 0) parts.push({ kind: "shown", rows: shown });
  return parts;
}
