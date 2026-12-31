import type { ChangeTotals, DiffHunk, FileDiff, FileStatus, WorkingDiffSide } from "../services/types";
import { groupOf, type NavigatorGroup } from "../features/changes/changeLabels";
import { buildCanvasRows, type CanvasRow, type DiffLayout } from "../features/changes/diffModel";
import { textRows, type CodeColumns } from "../features/changes/wrap";
import type { StagingRequest } from "../services/queries";
import { lineHeightFor, type Personality } from "../stores/preferences";
import { numbersOf } from "./diffParts";
import { groupByFolder } from "./fileGroups";

/** A hunk or a line; what else a diff says is a row of its own kind here. */
export type CodeRow = Exclude<CanvasRow, { kind: "section" | "note" }>;

export interface FileRowModel {
  kind: "file";
  key: string;
  file: FileStatus;
  open: boolean;
  position: number;
  setSize: number;
  /** Inside a new folder. */
  nested: boolean;
  /** Index after the last row that belongs to it. */
  end: number;
}

export type ReviewRow =
  | { kind: "group"; key: string; group: NavigatorGroup; count: number }
  | FileRowModel
  /** `waiting`: the text only says that something is being read. */
  | { kind: "message"; key: string; text: string; waiting: boolean }
  /** The heading of one side of a file that has both. */
  | { kind: "side"; key: string; side: WorkingDiffSide; added: number; deleted: number }
  /** `first` marks the opening row of a block of code; `numbers` aligns unified line-number gutters across the file. `position`/`setSize` are set on hunk rows only. */
  | { kind: "code"; key: string; path: string; hunk: DiffHunk; row: CodeRow; first: boolean; numbers: "both" | "old" | "new"; position?: number; setSize?: number }
  /** Room below the last line of an open file. */
  | { kind: "gap"; key: string };

const GROUPS: readonly NavigatorGroup[] = ["conflicts", "changes", "untracked"];

/** Groups files by review section (conflicts, changes, untracked), omitting empty groups. */
export function groupChanges(files: readonly FileStatus[]): Array<{ group: NavigatorGroup; members: FileStatus[] }> {
  return GROUPS.map((group) => ({ group, members: files.filter((file) => groupOf(file) === group) })).filter(({ members }) => members.length > 0);
}

/** The order in which files are listed: conflicts, then what Git knows, then what is new, and each of them by folder. */
export function inOrder(files: readonly FileStatus[]): FileStatus[] {
  return groupChanges(files).flatMap(({ members }) => groupByFolder(members).flatMap((folder) => folder.files));
}

/** Added and removed lines per file, staged and not staged together; null for a binary file. */
export function countsByPath(totals: ReadonlyArray<ChangeTotals | undefined>): ReadonlyMap<string, { added: number | null; removed: number | null }> {
  const map: Map<string, { added: number | null; removed: number | null }> = new Map();
  for (const file of totals.flatMap((side) => side?.files ?? [])) {
    const known = map.get(file.path);
    map.set(file.path, { added: file.added === null ? null : (known?.added ?? 0) + file.added, removed: file.deleted === null ? null : (known?.removed ?? 0) + file.deleted });
  }
  return map;
}

export function isNewFolder(file: FileStatus): boolean {
  return file.unstaged === "untracked" && file.path.endsWith("/");
}

/** The sides of a file that differ: staged from the last commit, the file on disk from what is staged. */
export function sidesOf(file: FileStatus): WorkingDiffSide[] {
  if (file.conflicted) return [];
  const sides: WorkingDiffSide[] = [];
  if (file.staged !== null) sides.push("staged");
  if (file.unstaged !== null) sides.push("unstaged");
  return sides;
}

/** A renamed file is two entries for Git: the new name, and the old one as deleted. */
export const stagedPaths = (file: FileStatus): string[] => (file.originalPath === null ? [file.path] : [file.path, file.originalPath]);

/** Returns the staging request that toggles a file between unstaged and staged, or null for conflicted/clean files. */
export function stageFile(file: FileStatus): StagingRequest | null {
  if (file.conflicted) return null;
  if (file.unstaged !== null) return { kind: "stage", paths: [file.path] };
  if (file.staged !== null) return { kind: "unstage", paths: stagedPaths(file) };
  return null;
}

/** Both sides of a file as shown. `held` diffs are the previous ones, kept while the file is read again. */
export interface FileDiffs {
  diffs: FileDiff[];
  loading: boolean;
  error: string | null;
  held: boolean;
}

/** What is in a new folder. */
export interface FolderContents {
  files: FileStatus[];
  truncated: boolean;
  loading: boolean;
  error: string | null;
}

interface ReviewSource {
  files: readonly FileStatus[];
  open: ReadonlySet<string>;
  layout: DiffLayout;
  diffs: ReadonlyMap<string, FileDiffs>;
  folders: ReadonlyMap<string, FolderContents>;
}

/** Everything the review shows, from top to bottom. */
export function buildReviewRows({ files, open, layout, diffs, folders }: ReviewSource): ReviewRow[] {
  const out: ReviewRow[] = [];
  const message = (path: string, text: string, waiting: boolean = false): void => {
    out.push({ kind: "message", key: `m:${path}:${out.length}`, text, waiting });
  };

  const appendDiffs = (file: FileStatus): void => {
    const { path } = file;
    const entry: FileDiffs | undefined = diffs.get(path);
    if (entry === undefined || entry.loading) {
      message(path, "Reading the diff…", true);
      return;
    }
    // A side that failed to load does not hide the side that did.
    const both: boolean = sidesOf(file).length > 1;
    const allHunks: DiffHunk[] = entry.diffs.flatMap((diff) => diff.hunks);
    const setSize: number = allHunks.length;
    let position = 0;
    for (const diff of entry.diffs) {
      const rows: readonly CanvasRow[] = buildCanvasRows([diff], layout);
      const side = diff.side as WorkingDiffSide;
      if (both) out.push({ kind: "side", key: `s:${path}:${side}`, side, added: diff.added, deleted: diff.deleted });
      // Named by the place of their hunk, so that rows are the same ones after another hunk has left.
      let place = 0;
      let start = 0;
      rows.forEach((row, index) => {
        if (row.kind === "section") return;
        if (row.kind === "note") {
          message(path, row.text);
          return;
        }
        const hunk = diff.hunks[row.hunkIndex] as DiffHunk;
        const numbers: "both" | "old" | "new" = numbersOf(hunk, allHunks);
        if (row.kind === "hunk") {
          [place, start, position] = [placeOf(path, side, hunk).line, index, position + 1];
          out.push({ kind: "code", key: `d:${path}:${side}:${place}:${index - start}`, path, hunk, row, first: index === 1, numbers, position, setSize });
          return;
        }
        out.push({ kind: "code", key: `d:${path}:${side}:${place}:${index - start}`, path, hunk, row, first: index === 1, numbers });
      });
    }
    if (entry.error !== null) message(path, `Could not read ${entry.diffs.length > 0 ? "the other side of the diff" : "the diff"}: ${entry.error}`);
  };

  const appendFile = (file: FileStatus, position: number, setSize: number, nested: boolean): void => {
    const isOpen: boolean = open.has(file.path) && !file.conflicted;
    const row: FileRowModel = { kind: "file", key: `f:${file.path}`, file, open: isOpen, position, setSize, nested, end: 0 };
    out.push(row);
    if (isOpen && isNewFolder(file)) appendFolder(file);
    else if (isOpen) {
      appendDiffs(file);
      out.push({ kind: "gap", key: `e:${file.path}` });
    }
    row.end = out.length;
  };

  const appendFolder = (file: FileStatus): void => {
    const contents: FolderContents | undefined = folders.get(file.path);
    if (contents === undefined || contents.loading) message(file.path, "Looking into the folder…", true);
    else if (contents.error !== null) message(file.path, `Could not look into the folder: ${contents.error}`);
    else {
      contents.files.forEach((child, index) => appendFile(child, index + 1, contents.files.length, true));
      if (contents.truncated) message(file.path, `These are the first ${contents.files.length.toLocaleString("en")} files in this folder.`);
    }
  };

  const groups = groupChanges(files);
  for (const { group, members } of groups) {
    if (groups.length > 1) out.push({ kind: "group", key: `g:${group}`, group, count: members.length });
    members.forEach((file, index) => appendFile(file, index + 1, members.length, false));
  }
  return out;
}

const HEIGHTS: Record<Personality, Record<Exclude<ReviewRow["kind"], "code">, number> & { hunk: number }> = {
  quiet: { group: 36, file: 32, message: 30, side: 28, gap: 12, hunk: 32 },
  deep: { group: 36, file: 28, message: 26, side: 24, gap: 8, hunk: 28 },
};

export const fileRowHeight = (personality: Personality): number => HEIGHTS[personality].file;

/** Height of a row before anybody has measured it; only lines that wrap can turn out otherwise. */
export function rowHeight(row: ReviewRow, personality: Personality, columns: CodeColumns): number {
  const heights = HEIGHTS[personality];
  if (row.kind !== "code") return heights[row.kind];
  if (row.row.kind === "hunk") return heights.hunk;
  return textRows(row.row, columns) * lineHeightFor(personality);
}

/**
 * Where a hunk is, on the side of its diff that staging does not touch: the
 * working tree for what is not staged, the last commit for what is. The place
 * stays the same while other hunks come and go.
 */
export interface HunkPlace {
  path: string;
  side: WorkingDiffSide;
  line: number;
}

export const placeOf = (path: string, side: WorkingDiffSide, hunk: DiffHunk): HunkPlace => ({
  path,
  side,
  line: side === "unstaged" ? hunk.newStart : hunk.oldStart,
});

export const samePlace = (a: HunkPlace | null | undefined, b: HunkPlace | null | undefined): boolean =>
  a != null && b != null && a.path === b.path && a.side === b.side && a.line === b.line;

/** Lines that were chosen belong to a hunk of one side of a file. */
export const hunkKey = (path: string, side: WorkingDiffSide, hunkIndex: number): string => `${path}\u0000${side}\u0000${hunkIndex}`;
