import { memo, useEffect, useMemo, useRef, type MouseEvent } from "react";
import { offsetsOf, useVirtualRows } from "../components/useVirtualRows";
import { isPartiallyStaged, splitPath, type NavigatorGroup } from "../features/changes/changeLabels";
import type { FileStatus } from "../services/types";
import { FolderLabel, groupByFolder, Squares } from "./fileGroups";
import { groupChanges } from "./reviewRows";
import { StageBox, stageState } from "./StageBox";

const HEADINGS: Record<NavigatorGroup, string> = { conflicts: "Conflicts", changes: "Changed", untracked: "New" };

type IndexRow =
  | { kind: "group"; key: string; group: NavigatorGroup; count: number }
  | { kind: "folder"; key: string; directory: string }
  | { kind: "file"; key: string; file: FileStatus };

/** The heading of a group is as high as in the list beside it, where the first one stands at the same height. */
const HEIGHT: Record<IndexRow["kind"], number> = { group: 36, folder: 28, file: 30 };

/** Files under the name of their folder, and of their group when there is more than one. They come in the order of the list beside them. */
function buildIndex(files: readonly FileStatus[]): IndexRow[] {
  const groups = groupChanges(files);
  return groups.flatMap(({ group, members }): IndexRow[] => [
    ...(groups.length > 1 ? [{ kind: "group" as const, key: `g ${group}`, group, count: members.length }] : []),
    ...groupByFolder(members).flatMap(({ directory, files: inside }): IndexRow[] => [
      ...(directory === "" ? [] : [{ kind: "folder" as const, key: `d ${group} ${directory}`, directory }]),
      ...inside.map((file) => ({ kind: "file" as const, key: `f ${file.path}`, file })),
    ]),
  ]);
}

interface ChangesIndexProps {
  /** In the order in which they are listed beside it. */
  files: readonly FileStatus[];
  counts: ReadonlyMap<string, { added: number | null; removed: number | null }>;
  /** The file that is being read. */
  current: string | null;
  onChoose: (path: string) => void;
  onStage: (file: FileStatus) => void;
}

/**
 * The changed files beside their diffs: which are staged, and the way to each
 * one. It is for the pointer: the list beside it says and does all of this for
 * the keyboard and for screen readers.
 */
export function ChangesIndex({ files, counts, current, onChoose, onStage }: ChangesIndexProps) {
  const container = useRef<HTMLDivElement>(null);
  const rows: readonly IndexRow[] = useMemo(() => buildIndex(files), [files]);
  const offsets = useMemo(() => offsetsOf(rows.map((row) => HEIGHT[row.kind])), [rows]);
  const { start, end, ensureVisible } = useVirtualRows(container, rows, offsets);
  const at: number = rows.findIndex((row) => row.kind === "file" && row.file.path === current);
  const activeTop: number | null = at >= 0 ? (offsets[at] as number) : null;
  // A neighbour comes into sight with it.
  useEffect(() => ensureVisible(at, at + 1, HEIGHT.folder), [at, ensureVisible]);

  return (
    <div ref={container} aria-hidden className="rg-index min-h-0 flex-1 overflow-x-hidden overflow-y-auto pb-4">
      <div className="rg-fade-anim relative" style={{ height: offsets.at(-1) }}>
        {activeTop !== null && (
          <span
            aria-hidden
            style={{ transform: `translate3d(0, ${activeTop + 6}px, 0)` }}
            className="pointer-events-none absolute top-0 left-0 z-10 h-[18px] w-0.5 rounded-full bg-accent transition-transform"
          />
        )}
        {rows.slice(start, end).map((row, offset) => {
          const place = { top: offsets[start + offset], height: HEIGHT[row.kind] };
          if (row.kind === "file") {
            const count = counts.get(row.file.path);
            return <Entry key={row.key} top={place.top as number} file={row.file} added={count?.added} removed={count?.removed} chosen={start + offset === at} onChoose={onChoose} onStage={onStage} />;
          }
          return row.kind === "group" ? (
            <p key={row.key} style={place} className={`absolute inset-x-0 flex items-end gap-2 pb-1.5 pl-3 text-sm font-semibold ${row.group === "conflicts" ? "text-danger" : "text-fg"}`}>
              {HEADINGS[row.group]}
              <span className="rg-figures font-normal text-fg-muted">{row.count.toLocaleString("en")}</span>
            </p>
          ) : (
            <div key={row.key} style={place} className="absolute inset-x-0 px-3 pt-1.5">
              <FolderLabel directory={row.directory} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface EntryProps {
  top: number;
  file: FileStatus;
  added: number | null | undefined;
  removed: number | null | undefined;
  chosen: boolean;
  onChoose: (path: string) => void;
  onStage: (file: FileStatus) => void;
}

const Entry = memo(function Entry({ top, file, added, removed, chosen, onChoose, onStage }: EntryProps) {
  const { name } = splitPath(file.path);
  const deleted: boolean = file.staged === "deleted" || file.unstaged === "deleted";
  const stage = (event: MouseEvent): void => {
    event.stopPropagation();
    event.preventDefault();
    onStage(file);
  };
  return (
    <div
      onClick={() => onChoose(file.path)}
      title={`${file.path}${isPartiallyStaged(file) ? ", partly staged" : ""}`}
      style={{ top, height: HEIGHT.file }}
      className={`absolute inset-x-0 flex cursor-default items-center gap-1 rounded-lg pr-3 pl-1.5 font-medium ${chosen ? "rg-chosen" : "hover:bg-hover"}`}
    >
      {file.conflicted ? <span className={`w-7 shrink-0 text-center font-bold ${chosen ? "" : "text-danger"}`}>!</span> : <StageBox state={stageState(file)} title={file.unstaged !== null ? "Stage" : "Unstage"} path={file.path} onClick={stage} />}
      <span className={`mr-2 min-w-0 flex-1 truncate ${deleted ? "line-through" : ""}`}>
        {name}
        {file.path.endsWith("/") && "/"}
      </span>
      {added != null && !file.conflicted && <Squares added={added} removed={removed ?? 0} />}
    </div>
  );
});
