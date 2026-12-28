import { memo, type MouseEvent } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "../components/Button";
import { CHANGE_LABELS, displayKind, isPartiallyStaged, stagingState, type NavigatorGroup } from "../features/changes/changeLabels";
import type { LineRef } from "../features/changes/diffModel";
import { languageOf, tokensOf, type Language } from "../features/changes/highlight";
import type { DiffHunk, FileStatus, HunkAction, WorkingDiffSide } from "../services/types";
import { ChangeWord, DiffText, FileName, HunkTitle, countLines, hunkPlace, numbersOf } from "./diffParts";
import { isNewFolder, type CodeRow, type FileRowModel, type ReviewRow } from "./reviewRows";
import { StageBox, stageState } from "./StageBox";

/** What can be done from a row. `index` is the row of the hunk or line it was done to. */
export type ReviewCommand =
  /** Opens or closes a file, or resolves its conflicts. */
  | { kind: "toggle"; file: FileStatus }
  | { kind: "stage-file"; file: FileStatus }
  | { kind: "discard-file"; file: FileStatus }
  | { kind: "go to hunk"; index: number }
  | { kind: "hunk"; index: number; action: HunkAction }
  | { kind: "choose line"; index: number; lineIndex: number; extend: boolean };

export type Act = (command: ReviewCommand) => void;

const GROUP_NAMES: Record<NavigatorGroup, string> = { conflicts: "Conflicts", changes: "Changed files", untracked: "New files" };

/** The row that has the keyboard. */
const currentTone = (current: boolean): string =>
  current ? "bg-selection group-focus-visible/list:outline-2 group-focus-visible/list:-outline-offset-2 group-focus-visible/list:outline-focus" : "";

const isMarkingText = (): boolean => window.getSelection()?.isCollapsed === false;

/** What is neither a file nor code. */
export const PlainRow = memo(function PlainRow({ row }: { row: Exclude<ReviewRow, { kind: "file" | "code" }> }) {
  switch (row.kind) {
    case "group":
      return (
        <p className={`flex h-full items-end gap-2 pb-1.5 text-sm font-semibold ${row.group === "conflicts" ? "text-danger" : "text-fg"}`}>
          {GROUP_NAMES[row.group]}
          <span className="rg-figures font-normal text-fg-muted">{row.count.toLocaleString("en")}</span>
        </p>
      );
    case "side":
      return (
        <p className="flex h-full items-center gap-4 text-sm text-fg-muted">
          <span className="font-semibold text-fg-secondary">{row.side === "staged" ? "Staged" : "Not staged"}</span>
          <span className="rg-figures">{countLines(row.added, row.deleted)}</span>
        </p>
      );
    case "message":
      return (
        <p title={row.text} className={`flex h-full items-center pr-5 pl-9 text-fg-muted ${row.waiting ? "rg-late" : ""}`}>
          <span className="truncate">{row.text}</span>
        </p>
      );
    case "gap":
      return null;
  }
});

interface FileRowProps {
  id: string;
  row: FileRowModel;
  /** Null for a binary file, undefined when nobody counted. */
  added: number | null | undefined;
  removed: number | null | undefined;
  current: boolean;
  act: Act;
}

export const FileRow = memo(function FileRow({ id, row, added, removed, current, act }: FileRowProps) {
  const { file, open } = row;
  const { path } = file;
  const kind = displayKind(file);
  const partly: boolean = isPartiallyStaged(file);
  const discardable: boolean = file.unstaged !== null && !file.conflicted;
  const folder: string | null = isNewFolder(file) ? describeFolder(file) : null;
  const counts: string | null = file.conflicted ? null : added === null ? "binary" : countLines(added, removed);
  /** Buttons in the row do their own thing. */
  const press = (command: ReviewCommand) => (event: MouseEvent) => {
    event.stopPropagation();
    // The box follows what Git says, not the click.
    event.preventDefault();
    act(command);
  };
  return (
    <div
      id={id}
      role="treeitem"
      aria-level={row.nested ? 2 : 1}
      aria-expanded={open}
      aria-selected={current}
      aria-posinset={row.position}
      aria-setsize={row.setSize}
      aria-label={`${path}, ${folder ?? (kind === null ? "Changed" : CHANGE_LABELS[kind].label)}, ${stagingState(file)}`}
      onClick={() => act({ kind: "toggle", file })}
      title={file.originalPath === null ? path : `${file.originalPath} → ${path}`}
      className={`group/file mr-3 flex h-full cursor-default items-center gap-3 rounded-lg pr-3 hover:bg-hover ${row.nested ? "pl-8" : "pl-1"} ${currentTone(current)}`}
    >
      {file.conflicted ? (
        <span className="w-7 shrink-0 text-center font-bold text-danger">!</span>
      ) : (
        <StageBox state={stageState(file)} title={discardable ? "Stage" : "Unstage"} path={path} onClick={press({ kind: "stage-file", file })} />
      )}
      <span className="-ml-2 flex min-w-0">
        <FileName path={path} />
      </span>
      <ChangeWord kind={kind} />
      {folder !== null && <span className="shrink-0 text-fg-muted">{folder}</span>}
      {file.originalPath !== null && <span className="min-w-0 truncate text-fg-muted">from {file.originalPath}</span>}
      {partly && <span className="shrink-0 text-fg-muted">partly staged</span>}
      {counts !== null && <span className="rg-figures shrink-0 text-fg-muted max-[680px]:hidden">{counts}</span>}
      {file.conflicted && (
        <Button variant="secondary" tabIndex={-1} aria-label={`Resolve… ${path}`} onClick={press({ kind: "toggle", file })} className="ml-1 h-6 text-sm">
          Resolve…
        </Button>
      )}
      {discardable && (
        // At the end, not where somebody presses to open the file.
        <Button
          variant="danger-text"
          tabIndex={-1}
          aria-label={`${file.unstaged === "untracked" ? "Delete" : "Discard changes in"} ${path}`}
          onClick={press({ kind: "discard-file", file })}
          className="ml-auto h-6 text-sm opacity-0 group-hover/file:opacity-100 focus-visible:opacity-100"
        >
          {file.unstaged === "untracked" ? "Delete…" : "Discard…"}
        </Button>
      )}
      {!file.conflicted && <ChevronDown aria-hidden className={`size-4 shrink-0 text-fg-muted transition-transform ${discardable ? "" : "ml-auto"} ${open ? "rotate-180" : ""}`} />}
    </div>
  );
});

function describeFolder({ untrackedCount: count, untrackedCountCapped: capped }: FileStatus): string {
  if (count === undefined) return "new folder";
  return `new folder, ${count.toLocaleString("en")}${capped === true ? " or more" : ""} file${count === 1 && capped !== true ? "" : "s"}`;
}

interface CodeRowViewProps {
  id: string;
  index: number;
  path: string;
  hunk: DiffHunk;
  /** The place of the hunk among those of its file. */
  position: number;
  setSize: number;
  row: CodeRow;
  /** Lines of the hunk that were chosen. */
  chosen: ReadonlySet<number> | undefined;
  /** Whether lines can be chosen here. */
  selectable: boolean;
  /** The keyboard is on this hunk, or on this line of it. */
  current: "hunk" | number | null;
  /** Why hunks cannot be staged now, or null. */
  blocked: string | null;
  act: Act;
}

/** A hunk heading, a line, or two lines side by side. */
export const CodeRowView = memo(function CodeRowView({ id, index, path, hunk, position, setSize, row, chosen, selectable, current, blocked, act }: CodeRowViewProps) {
  if (row.kind === "hunk") {
    return <HunkHeading id={id} index={index} path={path} hunk={hunk} position={position} setSize={setSize} side={row.side} chosen={chosen?.size ?? 0} current={current === "hunk"} blocked={blocked} act={act} />;
  }
  const language: Language | null = languageOf(path);
  const text = (ref: LineRef | null, numbers: "both" | "old" | "new") =>
    ref === null ? (
      <div className="rg-line" />
    ) : (
      <DiffText
        id={current === ref.lineIndex ? id : undefined}
        refLine={ref}
        tokens={tokensOf(hunk, ref.lineIndex, language)}
        numbers={numbers}
        chosen={selectable && ref.line.kind !== "context" ? chosen?.has(ref.lineIndex) === true : undefined}
        current={current === ref.lineIndex}
      />
    );
  return (
    <div
      onClick={(event) => {
        const line: string | undefined = (event.target as Element).closest<HTMLElement>("[data-line]")?.dataset.line;
        if (line !== undefined && !isMarkingText()) act({ kind: "choose line", index, lineIndex: Number(line), extend: event.shiftKey });
      }}
    >
      {row.kind === "line" ? (
        text(row, numbersOf(hunk))
      ) : (
        <div className="grid grid-cols-2 divide-x divide-divider">
          {text(row.left, "old")}
          {text(row.right, "new")}
        </div>
      )}
    </div>
  );
});

interface HunkHeadingProps {
  id: string;
  index: number;
  path: string;
  hunk: DiffHunk;
  position: number;
  setSize: number;
  side: WorkingDiffSide;
  chosen: number;
  current: boolean;
  blocked: string | null;
  act: Act;
}

function HunkHeading({ id, index, path, hunk, position, setSize, side, chosen, current, blocked, act }: HunkHeadingProps) {
  const what: string = chosen === 0 ? "hunk" : chosen === 1 ? "1 line" : `${chosen} lines`;
  const button = (action: HunkAction, verb: string, variant: "text" | "danger-text", className: string = "") => (
    <Button
      variant={variant}
      tabIndex={-1}
      disabled={blocked !== null}
      title={blocked ?? undefined}
      aria-label={`${verb} ${what}, ${hunkPlace(hunk).toLowerCase()} in ${path}`}
      onClick={(event) => {
        event.stopPropagation();
        act({ kind: "hunk", index, action });
      }}
      className={`h-6 text-sm ${className}`}
    >
      {verb} {what}
    </Button>
  );
  return (
    <div
      id={id}
      role="treeitem"
      aria-level={2}
      aria-posinset={position}
      aria-setsize={setSize}
      aria-selected={current}
      aria-label={`${hunkPlace(hunk)}, ${side === "staged" ? "staged" : "not staged"}`}
      onClick={() => act({ kind: "go to hunk", index })}
      className={`group/hunk flex h-full cursor-default items-center gap-4 pr-1 pl-3 font-sans text-sm text-fg-muted ${currentTone(current)}`}
    >
      <HunkTitle hunk={hunk} />
      <span className="flex shrink-0">
        {side === "unstaged" ? button("stage", "Stage", "text") : button("unstage", "Unstage", "text")}
        {side === "unstaged" && button("discard", "Discard", "danger-text", chosen > 0 || current ? "" : "opacity-0 group-hover/hunk:opacity-100 focus-visible:opacity-100")}
      </span>
    </div>
  );
}
