import { useCallback, useEffect, useRef, useState } from "react";
import type { FileDiff, WorkingDiffSide } from "../services/types";
import { hunkKey, type FileDiffs, type ReviewRow } from "./reviewRows";

/** Tracks selected diff line indices per hunk and resets stale selections and anchors when diffs refresh. */
export function useLineSelection(
  rows: readonly ReviewRow[],
  diffs: ReadonlyMap<string, FileDiffs>,
  versions: string,
  ignoreWhitespace: boolean,
) {
  // Chosen lines are numbers in one version of a diff: they go when it is read again.
  const [chosen, setChosen] = useState<ReadonlyMap<string, ReadonlySet<number>>>(new Map());
  /** The line that was chosen last: Shift chooses from there. */
  const anchor = useRef<{ key: string; line: number } | null>(null);
  const seenVersions = useRef<string>(versions);

  useEffect(() => {
    if (seenVersions.current === versions) return;
    const before: ReadonlySet<string> = new Set(seenVersions.current.split("\u0001"));
    const same: ReadonlySet<string> = new Set(
      versions
        .split("\u0001")
        .filter((entry) => before.has(entry))
        .map((entry) => entry.slice(0, entry.lastIndexOf("\u0000"))),
    );
    seenVersions.current = versions;
    // Any diff refresh can shift line indices, so never keep a stale Shift-click anchor.
    anchor.current = null;
    setChosen((current) => {
      const kept = [...current].filter(([key]) => same.has(key.slice(0, key.lastIndexOf("\u0000"))));
      return kept.length === current.size ? current : new Map(kept);
    });
  }, [versions]);

  const diffFor = useCallback(
    (path: string, side: WorkingDiffSide): FileDiff | undefined => diffs.get(path)?.diffs.find((diff) => diff.side === side),
    [diffs],
  );
  const selectable = useCallback(
    (path: string, side: WorkingDiffSide): boolean => !ignoreWhitespace && diffFor(path, side)?.status === "modified",
    [ignoreWhitespace, diffFor],
  );

  const choose = useCallback(
    (index: number, line: number, extend: boolean): void => {
      const row: ReviewRow | undefined = rows[index];
      if (row?.kind !== "code" || !selectable(row.path, row.row.side)) return;
      const key: string = hunkKey(row.path, row.row.side, row.row.hunkIndex);
      const from: number | null = extend && anchor.current?.key === key ? anchor.current.line : null;
      anchor.current = { key, line };
      setChosen((current) => {
        const lines: Set<number> = new Set(current.get(key));
        if (from !== null) {
          for (let at = Math.min(from, line); at <= Math.max(from, line); at += 1) {
            if (row.hunk.lines[at]?.kind !== "context") lines.add(at);
          }
        } else if (!lines.delete(line)) {
          lines.add(line);
        }
        const next: Map<string, ReadonlySet<number>> = new Map(current);
        if (lines.size === 0) next.delete(key);
        else next.set(key, lines);
        return next;
      });
    },
    [rows, selectable],
  );

  const clearSelection = useCallback((): void => {
    setChosen(new Map());
    anchor.current = null;
  }, []);

  return { chosen, anchor, diffFor, selectable, choose, clearSelection };
}
