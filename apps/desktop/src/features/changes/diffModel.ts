import type { DiffHunk, DiffLine, FileDiff, WorkingDiffSide } from "../../services/types";

/** Changed character range within a line, for word-level emphasis. */
export interface WordRange {
  start: number;
  end: number;
}

export interface LineRef {
  lineIndex: number;
  line: DiffLine;
  words: WordRange | null;
}

export type CanvasRow =
  | { kind: "section"; side: WorkingDiffSide; added: number; deleted: number }
  | { kind: "note"; side: WorkingDiffSide; text: string }
  | { kind: "hunk"; side: WorkingDiffSide; hunkIndex: number; hunk: DiffHunk }
  | ({ kind: "line"; side: WorkingDiffSide; hunkIndex: number } & LineRef)
  | { kind: "split"; side: WorkingDiffSide; hunkIndex: number; left: LineRef | null; right: LineRef | null };

export type DiffLayout = "unified" | "split";

/** Lines longer than this are not compared word by word. */
const WORD_DIFF_LIMIT = 400;

const inWord = (character: string | undefined): boolean => character !== undefined && /[\p{L}\p{N}_]/u.test(character);

/**
 * Character range that differs between two lines: everything between their
 * common beginning and end, in whole words. Null when the lines are identical
 * or too long, or when they have nothing in common (then emphasis adds nothing).
 */
export function changedRange(a: string, b: string): [WordRange, WordRange] | null {
  if (a === b || a.length > WORD_DIFF_LIMIT || b.length > WORD_DIFF_LIMIT) return null;
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  if (inWord(a[prefix]) || inWord(b[prefix])) while (prefix > 0 && inWord(a[prefix - 1])) prefix -= 1;
  if (inWord(a[a.length - suffix - 1]) || inWord(b[b.length - suffix - 1])) while (suffix > 0 && inWord(a[a.length - suffix])) suffix -= 1;
  if (prefix === 0 && suffix === 0) return null;
  return [
    { start: prefix, end: a.length - suffix },
    { start: prefix, end: b.length - suffix },
  ];
}

/**
 * Pairs each run of deletions with the run of additions that follows it,
 * which is how Git presents a modified block. Returns, per line index, the
 * index of its partner (or undefined).
 */
export function pairChanges(lines: readonly DiffLine[]): Map<number, number> {
  const partner: Map<number, number> = new Map();
  let index = 0;
  while (index < lines.length) {
    if (lines[index]?.kind !== "delete") {
      index += 1;
      continue;
    }
    let deletion = index;
    while (lines[index]?.kind === "delete") index++;
    const additions = index;
    while (deletion < additions && lines[index]?.kind === "add") {
      partner.set(deletion, index);
      partner.set(index, deletion);
      deletion++;
      index++;
    }
  }
  return partner;
}

function lineRefs(hunk: DiffHunk): LineRef[] {
  const partner: Map<number, number> = pairChanges(hunk.lines);
  const refs: LineRef[] = hunk.lines.map((line, lineIndex) => ({ lineIndex, line, words: null }));
  for (const ref of refs) {
    if (ref.line.kind !== "delete") continue;
    const match = partner.get(ref.lineIndex);
    if (match === undefined) continue;
    const added = refs[match] as LineRef;
    const ranges = changedRange(ref.line.content, added.line.content);
    if (ranges !== null) [ref.words, added.words] = ranges;
  }
  return refs;
}

function appendSplitRows(rows: CanvasRow[], side: WorkingDiffSide, hunkIndex: number, refs: readonly LineRef[]): void {
  let index = 0;
  while (index < refs.length) {
    const ref: LineRef = refs[index] as LineRef;
    if (ref.line.kind === "context") {
      rows.push({ kind: "split", side, hunkIndex, left: ref, right: ref });
      index += 1;
      continue;
    }
    let deletion = index;
    while (refs[index]?.line.kind === "delete") index++;
    const additions = index;
    while (deletion < additions || refs[index]?.line.kind === "add") {
      const left = deletion < additions ? (refs[deletion++] as LineRef) : null;
      const right = refs[index]?.line.kind === "add" ? (refs[index++] as LineRef) : null;
      rows.push({ kind: "split", side, hunkIndex, left, right });
    }
  }
}

/** Rows of a diff that was shown before: the same objects, so that lines that did not change are not drawn again. */
const built: WeakMap<FileDiff, Partial<Record<DiffLayout, readonly CanvasRow[]>>> = new WeakMap();

function rowsOf(diff: FileDiff, layout: DiffLayout): readonly CanvasRow[] {
  const known = built.get(diff) ?? {};
  built.set(diff, known);
  return (known[layout] ??= buildRows(diff, layout));
}

/** A file that is new or gone has one side only: beside it there would be an empty half. */
const hasTwoSides = ({ hunks }: FileDiff): boolean => hunks.some((hunk) => hunk.oldLines > 0) && hunks.some((hunk) => hunk.newLines > 0);

function buildRows(diff: FileDiff, layout: DiffLayout): CanvasRow[] {
  const side = diff.side as WorkingDiffSide;
  const beside: boolean = layout === "split" && hasTwoSides(diff);
  const rows: CanvasRow[] = [{ kind: "section", side, added: diff.added, deleted: diff.deleted }];
  if (diff.binary) return [...rows, { kind: "note", side, text: "This is a binary file, so there are no lines to compare." }];
  if (diff.tooLarge) return [...rows, { kind: "note", side, text: "This diff is larger than 2 MB or 20,000 lines and is not shown." }];
  if (diff.hunks.length === 0) return [...rows, { kind: "note", side, text: "No lines changed. The file may be empty, or only its permissions changed." }];
  diff.hunks.forEach((hunk: DiffHunk, hunkIndex: number) => {
    rows.push({ kind: "hunk", side, hunkIndex, hunk });
    const refs: LineRef[] = lineRefs(hunk);
    if (beside) {
      appendSplitRows(rows, side, hunkIndex, refs);
    } else {
      for (const ref of refs) rows.push({ kind: "line", side, hunkIndex, ...ref });
    }
  });
  return rows;
}

/** Builds the canvas rows for the staged and not-staged diffs of one file. */
export function buildCanvasRows(diffs: ReadonlyArray<FileDiff>, layout: DiffLayout): readonly CanvasRow[] {
  if (diffs.length === 1 && diffs[0]) return rowsOf(diffs[0], layout);
  return diffs.flatMap((diff) => rowsOf(diff, layout));
}
