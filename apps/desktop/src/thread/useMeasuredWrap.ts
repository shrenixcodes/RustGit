import { useLayoutEffect, useMemo, useState, type RefObject } from "react";
import { offsetsOf } from "../components/useVirtualRows";
import type { CodeColumns } from "../features/changes/wrap";
import type { Personality } from "../stores/preferences";
import { rowHeight, type CodeRow, type ReviewRow } from "./reviewRows";

/** Computes virtual row offsets and corrects estimates from measured heights of wrapped code rows. */
export function useMeasuredWrap(
  container: RefObject<HTMLDivElement | null>,
  rows: readonly ReviewRow[],
  personality: Personality,
  columns: CodeColumns,
): readonly number[] {
  // Lines that wrap are as high as the browser makes them; where they break is only estimated before.
  const measured = useMemo(() => new WeakMap<CodeRow, number>(), [columns, personality]);
  const [corrections, setCorrections] = useState<number>(0);
  const offsets = useMemo(
    () => offsetsOf(rows.map((row) => (row.kind === "code" ? measured.get(row.row) : undefined) ?? rowHeight(row, personality, columns))),
    [rows, personality, columns, measured, corrections],
  );
  useLayoutEffect(() => {
    let changed = false;
    for (const element of container.current?.querySelectorAll<HTMLElement>("[data-wraps]") ?? []) {
      const index = Number(element.dataset.index);
      const row: ReviewRow | undefined = rows[index];
      const height: number = (element.firstElementChild as HTMLElement | null)?.offsetHeight ?? 0;
      if (row?.kind !== "code" || height === 0 || height === (offsets[index + 1] as number) - (offsets[index] as number)) continue;
      measured.set(row.row, height);
      changed = true;
    }
    if (changed) setCorrections((count) => count + 1);
  });
  return offsets;
}
