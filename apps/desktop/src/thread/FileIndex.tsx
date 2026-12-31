import { memo, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { scrollerAround, turnPage } from "../components/scroller";
import { CHANGE_LABELS, splitPath } from "../features/changes/changeLabels";
import type { ChangeKind } from "../services/types";
import { countLines } from "./diffParts";
import { FolderLabel, Squares, type FileGroup } from "./fileGroups";

export interface ChangedFile {
  path: string;
  originalPath?: string | null;
  kind: ChangeKind;
  /** Null for a binary file, undefined when nobody counted. */
  additions?: number | null;
  deletions?: number | null;
}

interface FileIndexProps {
  /** DOM id; the entries get theirs from it. */
  id: string;
  groups: readonly FileGroup<ChangedFile>[];
  /** The file that is being read. */
  current: string | null;
  onChoose: (path: string) => void;
  /** Above the files: how much there is. */
  summary: ReactNode;
  /** Below them: what is not listed yet. */
  more: ReactNode;
}

/** The files of a commit by folder, beside their diffs: which one is being read, and the way to another. */
export function FileIndex({ id, groups, current, onChoose, summary, more }: FileIndexProps) {
  const list = useRef<HTMLDivElement>(null);
  const groupBox = useRef<HTMLDivElement>(null);
  const [indicatorY, setIndicatorY] = useState<number | null>(null);
  const files: readonly ChangedFile[] = groups.flatMap((group) => group.files);
  const index: number = files.findIndex((file) => file.path === current);
  const entry = (at: number): string => `${id}-${at}`;

  // Keep the active entry in sight and slide the selection rail without re-measuring on every render.
  useEffect(() => {
    const element: HTMLDivElement | null = list.current;
    const chosen: HTMLElement | null = index < 0 ? null : document.getElementById(entry(index));
    if (element === null || chosen === null) {
      setIndicatorY(null);
      return;
    }
    const [frame, box] = [element.getBoundingClientRect(), chosen.getBoundingClientRect()];
    if (box.top < frame.top + box.height) element.scrollTop -= frame.top + box.height - box.top;
    else if (box.bottom > frame.bottom - box.height) element.scrollTop += box.bottom - frame.bottom + box.height;
    const container: HTMLDivElement | null = groupBox.current;
    if (container !== null) setIndicatorY(chosen.offsetTop + 6);
  }, [id, index, files.length]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const places: Record<string, number> = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: files.length - 1 };
    const place: number | undefined = places[event.key];
    const file: ChangedFile | undefined = place === undefined ? undefined : files[Math.max(0, Math.min(files.length - 1, place))];
    if (file !== undefined) onChoose(file.path);
    else if (!turnPage(scrollerAround(event.currentTarget), event.key, event.shiftKey)) return;
    event.preventDefault();
  };

  let at = 0;
  return (
    <div ref={list} className="rg-index top-0 min-w-0 self-start overflow-x-hidden overflow-y-auto pb-4 pl-8 @max-[700px]/page:max-h-[40cqh] @min-[700px]/page:sticky @min-[700px]/page:-mr-3 @min-[700px]/page:max-h-[100cqh] @min-[700px]/page:pt-1">
      <p className="mb-1.5 text-balance text-fg-muted">{summary}</p>
      {files.length > 0 && (
        <div ref={groupBox} role="listbox" aria-label="Changed files" tabIndex={0} aria-activedescendant={index < 0 ? undefined : entry(index)} onKeyDown={onKeyDown} className="group/files rg-fade-anim relative -ml-3 outline-none">
          {indicatorY !== null && (
            <span
              aria-hidden
              style={{ transform: `translate3d(0, ${indicatorY}px, 0)` }}
              className="pointer-events-none absolute top-0 left-0 z-10 h-[18px] w-0.5 rounded-full bg-accent transition-transform"
            />
          )}
          {groups.map(({ directory, files: inside }) => (
            <div key={directory} role="group" aria-label={directory === "" ? "At the top" : directory} className="mt-2.25 first:mt-0">
              {directory !== "" && <FolderLabel directory={directory} className="h-5.5 px-3" />}
              {inside.map((file) => (
                <Entry key={file.path} id={entry(at++)} file={file} chosen={file.path === current} onChoose={onChoose} />
              ))}
            </div>
          ))}
        </div>
      )}
      {more}
    </div>
  );
}

const Entry = memo(function Entry({ id, file, chosen, onChoose }: { id: string; file: ChangedFile; chosen: boolean; onChoose: (path: string) => void }) {
  const { name } = splitPath(file.path);
  const counts: string | null = file.additions === null ? "binary" : countLines(file.additions, file.deletions);
  const from: string | null | undefined = file.originalPath;
  return (
    <div
      id={id}
      role="option"
      aria-selected={chosen}
      aria-label={[name, CHANGE_LABELS[file.kind].label, counts].filter((part) => part !== null).join(", ")}
      title={from == null ? file.path : `${from} → ${file.path}`}
      onClick={() => onChoose(file.path)}
      className={`flex h-7.5 cursor-default items-center gap-3 rounded-lg px-3 font-medium ${
        chosen ? "rg-chosen group-focus-visible/files:outline-2 group-focus-visible/files:outline-offset-1 group-focus-visible/files:outline-focus" : "hover:bg-hover"
      }`}
    >
      <span className={`min-w-0 flex-1 truncate ${file.kind === "deleted" ? "line-through" : ""}`}>{name}</span>
      {file.additions !== undefined && file.additions !== null && <Squares added={file.additions} removed={file.deletions ?? 0} />}
      {file.additions === null && <span className="shrink-0 text-xs opacity-80">binary</span>}
    </div>
  );
});
