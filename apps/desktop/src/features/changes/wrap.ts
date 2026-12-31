import { useLayoutEffect, useState, type RefObject } from "react";
import type { CanvasRow } from "./diffModel";

/** `tab-size` of `.rg-code`. */
const TAB = 4;

/**
 * Rows that a line of code takes in `columns` characters. Lines break after
 * spaces, and inside a word only when it is longer than a row, as the browser
 * does it for `overflow-wrap: anywhere`.
 */
export function wrappedRows(text: string, columns: number): number {
  if (text.length <= columns && (columns === Infinity || !text.includes("\t"))) return 1;
  let rows = 1;
  let column = 0;
  let word = 0;
  for (const character of text) {
    if (character === " " || character === "\t") {
      column += character === " " ? 1 : TAB - (column % TAB);
      word = column;
      continue;
    }
    if (column >= columns) {
      rows += 1;
      column = word > 0 && column - word < columns ? column - word : 0;
      word = 0;
    }
    column += 1;
  }
  return rows;
}

/** Characters that fit beside the line numbers, in one column of code and in each of two. */
export interface CodeColumns {
  unified: number;
  split: number;
}

/** Width reserved per `.rg-line-number` column, allowing 5–6 digit line numbers without wrapping overflow. */
const LINE_NUMBER_WIDTH = 48;
/** What a line needs besides its text, see `.rg-line` in styles/index.css: numbers, sign, and room at the end. */
const BESIDE = { unified: 2 * LINE_NUMBER_WIDTH + 32 + 24, split: LINE_NUMBER_WIDTH + 32 + 24 } as const;
/** Characters in the element that is measured. */
export const PROBE = "0".repeat(100);
const NOT_MEASURED: CodeColumns = { unified: Infinity, split: Infinity };

/** Measures how much code fits into `container`, whose code blocks are `inset` narrower. `probe` holds PROBE. */
export function useCodeColumns(container: RefObject<HTMLElement | null>, probe: RefObject<HTMLElement | null>, inset: number): CodeColumns {
  const [columns, setColumns] = useState<CodeColumns>(NOT_MEASURED);
  useLayoutEffect(() => {
    const outer: HTMLElement | null = container.current;
    const letters: HTMLElement | null = probe.current;
    if (outer === null || letters === null || typeof ResizeObserver === "undefined") return;
    const measure = (): void => {
      const width: number = outer.clientWidth - inset;
      const letter: number = letters.getBoundingClientRect().width / PROBE.length;
      if (letter <= 0 || width <= 0) return;
      const fits = (room: number): number => Math.max(10, Math.floor(room / letter));
      const next: CodeColumns = { unified: fits(width - BESIDE.unified), split: fits((width - 1) / 2 - BESIDE.split) };
      setColumns((current) => (current.unified === next.unified && current.split === next.split ? current : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(outer);
    // Its width changes when the font arrives and when the size of the code does.
    observer.observe(letters);
    return () => observer.disconnect();
  }, [container, probe, inset]);
  return columns;
}

/** Rows of text in a row of a diff. */
export function textRows(row: CanvasRow, columns: CodeColumns): number {
  if (row.kind === "line") return wrappedRows(row.line.content, columns.unified);
  if (row.kind === "split") {
    return Math.max(row.left === null ? 1 : wrappedRows(row.left.line.content, columns.split), row.right === null ? 1 : wrappedRows(row.right.line.content, columns.split));
  }
  return 1;
}
