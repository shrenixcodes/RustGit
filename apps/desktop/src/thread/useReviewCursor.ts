import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { WorkingDiffSide } from "../services/types";
import { hunkKey, placeOf, samePlace, type CodeRow, type HunkPlace, type ReviewRow } from "./reviewRows";

export type HunkRow = Extract<ReviewRow, { kind: "code" }> & { row: Extract<CodeRow, { kind: "hunk" }> };

export const isHunk = (row: ReviewRow | undefined): row is HunkRow => row?.kind === "code" && row.row.kind === "hunk";
export const placeOfRow = (row: HunkRow): HunkPlace => placeOf(row.path, row.row.side, row.hunk);

export type LineStop = { index: number; line: number; column: "unified" | "left" | "right" };

/** Changed lines of the hunk at `index` and their visual column/row position. */
export function linesOf(rows: readonly ReviewRow[], index: number): LineStop[] {
  const out: LineStop[] = [];
  for (let at = index + 1; at < rows.length; at += 1) {
    const row: ReviewRow | undefined = rows[at];
    if (row?.kind !== "code" || row.row.kind === "hunk") break;
    if (row.row.kind === "line") {
      if (row.row.line.kind !== "context") out.push({ index: at, line: row.row.lineIndex, column: "unified" });
      continue;
    }
    if (row.row.left !== null && row.row.left.line.kind !== "context") out.push({ index: at, line: row.row.left.lineIndex, column: "left" });
    if (row.row.right !== null && row.row.right.line.kind !== "context") out.push({ index: at, line: row.row.right.lineIndex, column: "right" });
  }
  return out;
}

const orderedLines = (rows: readonly ReviewRow[], index: number): LineStop[] => linesOf(rows, index).sort((a, b) => a.line - b.line);

/** Whether a hunk of the same file comes before a place where none is any more. */
function isBefore(row: HunkRow, place: HunkPlace): boolean {
  if (row.path !== place.path) return false;
  if (row.row.side !== place.side) return row.row.side === "staged";
  return placeOfRow(row).line <= place.line;
}

export const keyOfHunk = (row: ReviewRow | undefined): string | null => (isHunk(row) ? hunkKey(row.path, row.row.side, row.row.hunkIndex) : null);

/** The row of the new folder that a file is in. */
export function folderOf(rows: readonly ReviewRow[], index: number): number | undefined {
  for (let at = index; at >= 0; at -= 1) {
    const row: ReviewRow | undefined = rows[at];
    if (row?.kind === "file" && !row.nested) return at;
  }
  return undefined;
}

interface UseReviewCursorOptions {
  rows: readonly ReviewRow[];
  fileRows: readonly number[];
  hunkRows: readonly number[];
  selected: string | null;
  versions: string;
  select: (path: string) => void;
  selectable: (path: string, side: WorkingDiffSide) => boolean;
  choose: (index: number, line: number, extend: boolean) => void;
  anchor: RefObject<{ key: string; line: number } | null>;
  ensureVisible: (index: number, last?: number, covered?: number) => void;
  coveredFor: (index: number) => number;
  busy: (path: string) => boolean;
  onFlashHunk: (place: HunkPlace) => void;
}

/** Tracks keyboard cursor state across files, hunks, and lines, including split-column navigation. */
export function useReviewCursor({
  rows,
  fileRows,
  hunkRows,
  selected,
  versions,
  select,
  selectable,
  choose,
  anchor,
  ensureVisible,
  coveredFor,
  busy,
  onFlashHunk,
}: UseReviewCursorOptions) {
  const [inside, setInside] = useState<{ hunk: HunkPlace; line: number | null } | null>(null);
  const cursor = useMemo(() => {
    const file: number = selected === null ? -1 : rows.findIndex((row) => row.kind === "file" && row.file.path === selected);
    if (file < 0 || inside === null || inside.hunk.path !== selected) return { file, hunk: -1, line: -1 };
    const hunk: number = hunkRows.find((index) => index > file && samePlace(placeOfRow(rows[index] as HunkRow), inside.hunk)) ?? -1;
    return { file, hunk, line: hunk < 0 || inside.line === null ? -1 : (linesOf(rows, hunk).find(({ line }) => line === inside.line)?.index ?? -1) };
  }, [rows, hunkRows, selected, inside]);
  const current: number = cursor.line >= 0 ? cursor.line : cursor.hunk >= 0 ? cursor.hunk : cursor.file;
  /** The hunk that had the keyboard was staged or discarded, and there was none after it. */
  const spent: boolean = inside !== null && inside.hunk.path === selected && cursor.hunk < 0;

  // Clamp or clear `inside.line` whenever underlying diff versions change so the cursor never targets a removed line.
  const seenVersions = useRef<string>(versions);
  useEffect(() => {
    if (seenVersions.current === versions) return;
    seenVersions.current = versions;
    setInside((cur) => {
      if (cur === null || cur.line === null) return cur;
      const fileIndex: number = rows.findIndex((row) => row.kind === "file" && row.file.path === cur.hunk.path);
      const hunkIndex: number = fileIndex < 0 ? -1 : (hunkRows.find((index) => index > fileIndex && samePlace(placeOfRow(rows[index] as HunkRow), cur.hunk)) ?? -1);
      if (hunkIndex < 0) return { hunk: cur.hunk, line: null };
      const stops: LineStop[] = orderedLines(rows, hunkIndex);
      if (stops.some((stop) => stop.line === cur.line)) return cur;
      const clamped: LineStop | undefined = stops.length === 0 ? undefined : (stops.find((stop) => stop.line >= (cur.line as number)) ?? stops.at(-1));
      return { hunk: cur.hunk, line: clamped?.line ?? null };
    });
  }, [versions, rows, hunkRows]);

  const show = useCallback(
    (index: number): void => {
      const row: ReviewRow | undefined = rows[index];
      if (row?.kind !== "code") ensureVisible(index);
      else ensureVisible(index, isHunk(row) ? (linesOf(rows, index).at(-1)?.index ?? index) : index, coveredFor(index));
    },
    [rows, ensureVisible, coveredFor],
  );

  const follow = useRef<boolean>(false);
  useEffect(() => {
    if (!follow.current || cursor.hunk < 0 || busy(selected ?? "")) return;
    follow.current = false;
    show(cursor.hunk);
  });

  const goOn = useCallback(
    (place: HunkPlace, flash: boolean = false): void => {
      select(place.path);
      setInside({ hunk: place, line: null });
      if (flash) onFlashHunk(place);
    },
    [select, onFlashHunk],
  );

  const goToFile = (index: number | undefined): void => {
    const row: ReviewRow | undefined = rows[index ?? -1];
    if (row?.kind !== "file") return;
    select(row.file.path);
    setInside(null);
    ensureVisible(index as number);
  };

  const goToHunk = (index: number | undefined): void => {
    const row: ReviewRow | undefined = rows[index ?? -1];
    if (!isHunk(row)) return;
    goOn(placeOfRow(row), true);
    show(index as number);
  };

  const goToLine = (stop: LineStop | undefined, extend: boolean = false): void => {
    const row: ReviewRow | undefined = rows[stop?.index ?? -1];
    if (stop === undefined || row?.kind !== "code") return;
    if (extend) choose(stop.index, stop.line, true);
    select(row.path);
    setInside({ hunk: placeOf(row.path, row.row.side, row.hunk), line: stop.line });
    show(stop.index);
  };

  const moveFile = (step: 1 | -1): void => {
    const at: number = fileRows.indexOf(cursor.file);
    goToFile(fileRows[at < 0 ? 0 : Math.max(0, Math.min(fileRows.length - 1, at + step))]);
  };

  const moveHunk = (step: 1 | -1): void => {
    if (cursor.hunk >= 0) {
      goToHunk(hunkRows[hunkRows.indexOf(cursor.hunk) + step]);
      return;
    }
    // Without a hunk start from the file, or from the gap where the last one was.
    const passed = (index: number): boolean => index < cursor.file || (spent && inside !== null && isBefore(rows[index] as HunkRow, inside.hunk));
    const below: number = hunkRows.findIndex((index) => !passed(index));
    goToHunk(hunkRows[step === 1 ? below : (below < 0 ? hunkRows.length : below) - 1]);
  };

  const moveLine = (step: 1 | -1, extend: boolean): void => {
    const rawStops: LineStop[] = linesOf(rows, cursor.hunk);
    const active: LineStop | undefined = rawStops.find(({ line }) => line === inside?.line);
    const splitColumn: "left" | "right" | null = active !== undefined && active.column !== "unified" ? active.column : null;
    // In split view keep vertical movement inside the active side so the cursor never jumps columns or upwards.
    const stops: LineStop[] = splitColumn !== null && !extend ? rawStops.filter((stop) => stop.column === splitColumn) : [...rawStops].sort((a, b) => a.line - b.line);
    const at: number = stops.findIndex(({ line }) => line === inside?.line);
    if (extend) {
      const key: string | null = keyOfHunk(rows[cursor.hunk]);
      if (anchor.current?.key !== key && inside?.line != null) choose(cursor.line, inside.line, false);
      goToLine(stops[at + step], true);
      return;
    }
    if (stops[at + step] !== undefined) {
      goToLine(stops[at + step]);
      return;
    }
    // Skip non-selectable hunks until finding one whose lines can be chosen.
    const startPos: number = hunkRows.indexOf(cursor.hunk);
    for (let pos = startPos + step; pos >= 0 && pos < hunkRows.length; pos += step) {
      const index: number = hunkRows[pos] as number;
      const row: ReviewRow | undefined = rows[index];
      if (!isHunk(row) || !selectable(row.path, row.row.side)) continue;
      const candidateStops: LineStop[] = linesOf(rows, index);
      if (candidateStops.length === 0) continue;
      const preferred: LineStop[] = splitColumn !== null ? candidateStops.filter((stop) => stop.column === splitColumn) : [];
      const pool: LineStop[] = preferred.length > 0 ? preferred : candidateStops;
      goToLine(pool.at(step === 1 ? 0 : -1));
      return;
    }
  };

  return {
    inside,
    setInside,
    cursor,
    current,
    spent,
    follow,
    goOn,
    goToFile,
    goToHunk,
    goToLine,
    moveFile,
    moveHunk,
    moveLine,
  };
}
