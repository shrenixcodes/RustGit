import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { ChangeTotals, FileStatus } from "../services/types";
import { lineHeightFor, type Personality } from "../stores/preferences";
import { filesThatFit } from "./diffParts";
import { isNewFolder } from "./reviewRows";

/** Lines of a new file, as long as nobody has counted them. */
const NEW_FILE_LINES = 12;

/** Files whose diff can be shown right away and says more than their name. Of a deleted file the name says it all, unless there is nothing else. */
function worthReading(files: readonly FileStatus[]): FileStatus[] {
  const readable: FileStatus[] = files.filter((file) => !file.conflicted && !isNewFolder(file));
  const others: FileStatus[] = readable.filter((file) => file.staged !== "deleted" && file.unstaged !== "deleted");
  return others.length > 0 ? others : readable;
}

interface UseAutoOpenFilesOptions {
  files: readonly FileStatus[];
  totals: ReadonlyArray<ChangeTotals | undefined>;
  counted: boolean;
  personality: Personality;
  frame: RefObject<HTMLDivElement | null>;
}

/** Tracks open review files and auto-expands as many initial diffs as fit in the viewport once totals arrive. */
export function useAutoOpenFiles({ files, totals, counted, personality, frame }: UseAutoOpenFilesOptions) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(worthReading(files).slice(0, 1).map((file) => file.path)));
  const chosen = useRef<boolean>(false);

  useEffect(() => {
    if (!counted || chosen.current) return;
    chosen.current = true;
    const lines: Map<string, number> = new Map();
    for (const file of totals.flatMap((side) => side?.files ?? [])) {
      lines.set(file.path, (lines.get(file.path) ?? 0) + (file.added ?? 0) + (file.deleted ?? 0));
    }
    const room: number = (frame.current?.clientHeight || 600) / lineHeightFor(personality) - files.length * 1.5;
    const fitting: ReadonlySet<string> = filesThatFit(
      worthReading(files).map((file) => ({ path: file.path, lines: file.unstaged === "untracked" ? NEW_FILE_LINES : (lines.get(file.path) ?? 0) })),
      room,
    );
    setOpen((current) => new Set([...current, ...fitting]));
  }, [counted, totals, files, personality, frame]);

  const change = useCallback((update: (current: ReadonlySet<string>) => ReadonlySet<string>): void => {
    chosen.current = true;
    setOpen(update);
  }, []);

  const toggle = useCallback(
    (path: string): void =>
      change((current) => {
        const next: Set<string> = new Set(current);
        if (!next.delete(path)) next.add(path);
        return next;
      }),
    [change],
  );

  return { open, change, toggle };
}
