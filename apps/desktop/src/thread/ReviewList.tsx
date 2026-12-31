import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { ContextMenu } from "../components/Menu";
import { PAGE_SCROLLER } from "../components/scroller";
import { rowAtOffset, useVirtualRows } from "../components/useVirtualRows";
import type { DiffLayout } from "../features/changes/diffModel";
import { PROBE, textRows, useCodeColumns } from "../features/changes/wrap";
import type { useStaging } from "../services/queries";
import type { FileStatus } from "../services/types";
import { lineHeightFor, usePreferences, type Personality } from "../stores/preferences";
import { useWorkspace } from "../stores/workspace";
import { readingLine } from "./reading";
import { CodeRowView, FileRow, PlainRow, type ReviewCommand } from "./ReviewRow";
import { buildReviewRows, fileRowHeight, hunkKey, isNewFolder, placeOf, samePlace, type CodeRow, type HunkPlace, type ReviewRow } from "./reviewRows";
import { useLineSelection } from "./useLineSelection";
import { useMeasuredWrap } from "./useMeasuredWrap";
import { useReviewActions } from "./useReviewActions";
import { folderOf, isHunk, linesOf, placeOfRow, useReviewCursor } from "./useReviewCursor";
import { useReviewDiffs } from "./useReviewDiffs";

/** A file that somebody asked for, outside of the list. `at` grows with every request. */
export interface Jump {
  path: string;
  at: number;
}

interface ReviewListProps {
  repositoryId: number;
  files: readonly FileStatus[];
  open: ReadonlySet<string>;
  layout: DiffLayout;
  ignoreWhitespace: boolean;
  counts: ReadonlyMap<string, { added: number | null; removed: number | null }>;
  staging: ReturnType<typeof useStaging>;
  /** Shown when there are no files. */
  empty: string;
  focusOnOpen: boolean;
  jump: Jump | null;
  /** Which file is at the top, or has the keyboard. */
  onReading: (path: string) => void;
  onToggle: (path: string) => void;
  onResolve: (path: string) => void;
  /** The file changed while the question about one of its hunks was open. */
  onOutdated: () => void;
}

/**
 * Every changed file once, with what is staged and what is not below it when
 * it is open. The keyboard goes into a file, a hunk and a line with Right and
 * back out with Left; s, u and d act on where it is.
 */
export function ReviewList({ repositoryId, files, open, layout, ignoreWhitespace, counts, staging, empty, focusOnOpen, jump, onReading, onToggle, onResolve, onOutdated }: ReviewListProps) {
  const personality: Personality = usePreferences((state) => state.personality);
  const selected: string | null = useWorkspace((state) => state.selectedChange?.path ?? null);
  const selectChange = useWorkspace((state) => state.selectChange);
  const select = useCallback((path: string): void => selectChange({ path, side: "unstaged" }), [selectChange]);
  const container = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const columns = useCodeColumns(container, probe, 0);

  const { diffs, folders, versions } = useReviewDiffs(repositoryId, files, open, ignoreWhitespace);
  const rows: readonly ReviewRow[] = useMemo(() => buildReviewRows({ files, open, layout, diffs, folders }), [files, open, layout, diffs, folders]);
  const fileRows: number[] = useMemo(() => rows.flatMap((row, index) => (row.kind === "file" ? [index] : [])), [rows]);
  const hunkRows: number[] = useMemo(() => rows.flatMap((row, index) => (isHunk(row) ? [index] : [])), [rows]);

  const offsets = useMeasuredWrap(container, rows, personality, columns);
  const { start, end, ensureVisible, scrollTo } = useVirtualRows(container, rows, offsets);
  /** Height of one sticky file/folder header. Nested files inside an open folder sit below the folder header. */
  const fileHeight: number = fileRowHeight(personality);
  const coveredFor = useCallback(
    (index: number): number => {
      const folderIndex: number | undefined = folderOf(rows, index);
      if (folderIndex === undefined) return fileHeight;
      const folderRow: ReviewRow | undefined = rows[folderIndex];
      return folderRow?.kind === "file" && isNewFolder(folderRow.file) && index > folderIndex && index < folderRow.end ? 2 * fileHeight : fileHeight;
    },
    [rows, fileHeight],
  );

  // Brief opacity flash on newly navigated or post-stage hunk rows without shifting layout.
  const [flash, setFlash] = useState<{ place: HunkPlace; fading: boolean } | null>(null);
  const flashTimer = useRef<number>(0);
  const onFlashHunk = useCallback((place: HunkPlace): void => {
    window.clearTimeout(flashTimer.current);
    setFlash({ place, fading: false });
    flashTimer.current = window.setTimeout(() => {
      setFlash((cur) => (cur !== null && samePlace(cur.place, place) ? { ...cur, fading: true } : cur));
    }, 24);
  }, []);
  useEffect(() => () => window.clearTimeout(flashTimer.current), []);

  const { chosen, anchor, diffFor, selectable, choose, clearSelection } = useLineSelection(rows, diffs, versions, ignoreWhitespace);
  /** Diffs that are being read again are out of date: nothing may be staged or discarded from them. */
  const busy = useCallback((path: string): boolean => staging.isPending || diffs.get(path)?.held === true, [staging.isPending, diffs]);

  const cursorState = useReviewCursor({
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
  });
  const { inside, setInside, cursor, current, spent, follow, goOn, goToFile, goToHunk, moveFile, moveHunk, moveLine } = cursorState;

  // While somebody scrolls, the file at the top is the one being read, and otherwise the one that has the keyboard.
  const byHand = useRef<boolean>(false);
  /** Files in a new folder are listed under its name. */
  const listed = (path: string): string => files.find((file) => isNewFolder(file) && path.startsWith(file.path))?.path ?? path;
  const onScroll = (): void => {
    const element: HTMLDivElement | null = container.current;
    if (element === null || !byHand.current || fileRows.length === 0) return;
    const line: number = readingLine(element.scrollTop, element.scrollHeight - element.clientHeight, element.clientHeight, fileHeight);
    const at: number = rowAtOffset(offsets, element.scrollTop + line);
    const row: ReviewRow | undefined = rows[fileRows.filter((index) => index <= at).at(-1) ?? (fileRows[0] as number)];
    if (row?.kind === "file") onReading(listed(row.file.path));
  };
  useEffect(() => {
    if (selected === null) return;
    byHand.current = false;
    onReading(listed(selected));
    // Only when the keyboard goes to another file.
  }, [selected, onReading]);

  // The file that was asked for comes to the top.
  const jumped = useRef<number>(jump?.at ?? 0);
  useEffect(() => {
    if (jump === null || jump.at === jumped.current || container.current === null) return;
    jumped.current = jump.at;
    const index: number = rows.findIndex((row) => row.kind === "file" && row.file.path === jump.path);
    if (index < 0) return;
    byHand.current = false;
    select(jump.path);
    setInside(null);
    scrollTo(offsets[index] as number);
    container.current.focus({ preventScroll: true });
  }, [jump, rows, offsets, select, setInside, scrollTo]);

  const toggle = (file: FileStatus): void => {
    select(file.path);
    setInside(null);
    if (file.conflicted) {
      onResolve(file.path);
      return;
    }
    // The name of a file whose beginning is out of sight stays where it was clicked.
    const rowIndex: number = rows.findIndex((row) => row.kind === "file" && row.file === file);
    if (rowIndex >= 0) {
      const top: number = offsets[rowIndex] as number;
      if (open.has(file.path) && container.current !== null && container.current.scrollTop > top) scrollTo(top);
    }
    onToggle(file.path);
  };

  const actions = useReviewActions({
    rows,
    hunkRows,
    diffs,
    open,
    ignoreWhitespace,
    staging,
    chosen,
    diffFor,
    busy,
    select,
    goOn,
    toggle,
    onResolve,
    onOutdated,
  });
  const { discard, setDiscard, menu, setMenu, runHunk, stageFile, unstageFile, discardFile, fileItems, hunkItems, confirmDiscard } = actions;

  const act = (command: ReviewCommand): void => {
    const row: ReviewRow | undefined = "index" in command ? rows[command.index] : undefined;
    switch (command.kind) {
      case "toggle":
        toggle(command.file);
        break;
      case "stage-file":
        stageFile(command.file);
        break;
      case "discard-file":
        discardFile(command.file);
        break;
      case "go to hunk":
        if (isHunk(row)) goOn(placeOfRow(row), true);
        break;
      case "hunk":
        if (isHunk(row)) runHunk(row, command.action);
        break;
      case "choose line":
        if (row?.kind !== "code") break;
        choose(command.index, command.lineIndex, command.extend);
        select(row.path);
        setInside({ hunk: placeOf(row.path, row.row.side, row.hunk), line: command.lineIndex });
        break;
    }
  };
  const latest = useRef(act);
  latest.current = act;
  const dispatch = useCallback((command: ReviewCommand): void => latest.current(command), []);

  /** To the first hunk of an open file, or the first file of an open folder. */
  const goInto = (index: number): void => {
    const row: ReviewRow | undefined = rows[index];
    if (row?.kind !== "file") return;
    if (isNewFolder(row.file)) goToFile(rows[index + 1]?.kind === "file" ? index + 1 : undefined);
    else goToHunk(hunkRows.find((hunk) => hunk > index && hunk < row.end));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // Enter and Space on a button press that button.
    if ((event.key === "Enter" || event.key === " ") && event.target !== event.currentTarget) return;
    const level: "file" | "hunk" | "line" = cursor.line >= 0 ? "line" : cursor.hunk >= 0 ? "hunk" : "file";
    const fileRow: ReviewRow | undefined = rows[cursor.file];
    const file: FileStatus | undefined = fileRow?.kind === "file" ? fileRow.file : undefined;
    const hunkRow: ReviewRow | undefined = rows[cursor.hunk];
    const hunk = isHunk(hunkRow) ? hunkRow : null;
    const line: number | null = level === "line" ? (inside?.line ?? null) : null;
    const step: 1 | -1 = event.key === "ArrowDown" ? 1 : -1;
    follow.current = "sud ".includes(event.key);
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp":
        if (level === "line") moveLine(step, event.shiftKey);
        else if (level === "hunk") moveHunk(step);
        else moveFile(step);
        break;
      case "ArrowRight":
        if (file === undefined) moveFile(1);
        else if (level === "hunk" && hunk !== null && selectable(hunk.path, hunk.row.side)) cursorState.goToLine(linesOf(rows, cursor.hunk)[0]);
        else if (level === "file" && (file.conflicted || !open.has(file.path))) toggle(file);
        else if (level === "file") goInto(cursor.file);
        break;
      case "ArrowLeft":
        if (level === "line" && hunk !== null) goToHunk(cursor.hunk);
        else if (level === "hunk") goToFile(cursor.file);
        else if (file !== undefined && open.has(file.path) && !file.conflicted) toggle(file);
        else if (fileRow?.kind === "file" && fileRow.nested) goToFile(folderOf(rows, cursor.file));
        break;
      case "Enter":
        if (file !== undefined) toggle(file);
        break;
      case " ":
        if (level === "line") choose(cursor.line, line as number, event.shiftKey);
        else if (hunk !== null) runHunk(hunk, hunk.row.side === "staged" ? "unstage" : "stage");
        else if (file !== undefined && !spent) stageFile(file);
        break;
      case "n":
        moveHunk(1);
        break;
      case "p":
        moveHunk(-1);
        break;
      case "s":
        if (hunk !== null) runHunk(hunk, "stage", line);
        else if (file !== undefined && !spent && file.unstaged !== null) stageFile(file);
        break;
      case "u":
        if (hunk !== null) runHunk(hunk, "unstage", line);
        else if (file !== undefined && !spent) unstageFile(file);
        break;
      case "d":
      case "Delete":
        if (hunk !== null) runHunk(hunk, "discard", line);
        else if (file !== undefined && !spent) discardFile(file);
        break;
      case "Escape":
        if (chosen.size > 0) clearSelection();
        else if (level === "line") goToHunk(cursor.hunk);
        else return; // The thread closes the changes.
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  /** The list was reached with the keyboard: start with what is on screen, without moving it. */
  const byPointer = useRef<boolean>(false);
  useEffect(() => {
    const reset = (): void => {
      byPointer.current = false;
    };
    window.addEventListener("pointerup", reset);
    window.addEventListener("pointercancel", reset);
    return () => {
      window.removeEventListener("pointerup", reset);
      window.removeEventListener("pointercancel", reset);
    };
  }, []);
  const selectFirstVisible = (): void => {
    const top: number = container.current?.scrollTop ?? 0;
    const first: number = top <= 0 ? 0 : rowAtOffset(offsets, top + 1);
    const row: ReviewRow | undefined = rows[fileRows.find((index) => index >= first) ?? fileRows.at(-1) ?? -1];
    if (row?.kind === "file") select(row.file.path);
  };
  useEffect(() => {
    if (focusOnOpen) container.current?.focus({ preventScroll: true });
    // Only when the changes are opened.
  }, []);

  const onContextMenu = (event: MouseEvent<HTMLDivElement>): void => {
    if (window.getSelection()?.isCollapsed === false) return;
    const keyboard: boolean = event.target === container.current;
    const element: HTMLElement | null = keyboard
      ? (container.current?.querySelector<HTMLElement>(`[data-index="${current}"]`) ?? null)
      : (event.target as Element).closest<HTMLElement>("[data-index]");
    const index = Number(element?.dataset.index ?? -1);
    const row: ReviewRow | undefined = rows[index];
    if (element === null || row === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    const rect: DOMRect = element.getBoundingClientRect();
    const at = keyboard ? { x: rect.left + 40, y: Math.min(rect.bottom, rect.top + coveredFor(index)) } : { x: event.clientX, y: event.clientY };
    if (row.kind === "file") {
      select(row.file.path);
      setInside(null);
      setMenu({ label: row.file.path, at, items: fileItems(row.file) });
    } else if (row.kind === "code") {
      const hunk: ReviewRow | undefined = rows[hunkRows.filter((other) => other <= index).at(-1) ?? -1];
      if (isHunk(hunk)) setMenu({ label: `Hunk in ${row.path}`, at, items: hunkItems(hunk) });
    }
  };

  const lineHeight: number = lineHeightFor(personality);
  const slack = { unified: columns.unified - 4, split: columns.split - 4 };

  // The names of open files that begin above the window stay at its top; the row that has the keyboard must exist.
  const shown: number[] = [];
  for (const index of fileRows) {
    if (index >= start) break;
    if ((rows[index] as { end: number }).end > start) shown.push(index);
  }
  if (current >= 0 && current < start && !shown.includes(current)) shown.push(current);
  shown.sort((a, b) => a - b);
  for (let index = start; index < end; index += 1) shown.push(index);
  if (current >= end) shown.push(current);

  const renderRow = (index: number) => {
    const row = rows[index] as ReviewRow;
    const top = offsets[index] as number;
    const height: number = (offsets[index + 1] as number) - top;
    const id: string = domId(index);
    if (row.kind === "file") {
      const count = counts.get(row.file.path);
      // Folder headers stay above sticky nested file headers so scrolling never overlaps them.
      return (
        <div key={row.key} style={{ top, height: (offsets[row.end] as number) - top }} className={`pointer-events-none absolute inset-x-0 ${row.nested ? "z-10" : "z-20"}`}>
          <div data-index={index} style={{ height, top: row.nested ? fileHeight : 0 }} className={`pointer-events-auto bg-canvas ${row.open ? "sticky" : ""}`}>
            <FileRow id={id} row={row} added={count?.added} removed={count?.removed} current={index === current} act={dispatch} />
          </div>
        </div>
      );
    }
    if (row.kind !== "code") {
      return (
        <div key={row.key} style={{ top, height }} className="absolute inset-x-0">
          <PlainRow row={row} />
        </div>
      );
    }
    const { row: code, path } = row;
    const wraps: boolean = code.kind !== "hunk" && (height > lineHeight || textRows(code, slack) > 1 || !isPlain(code));
    return (
      <div
        key={row.key}
        data-index={index}
        data-wraps={wraps || undefined}
        style={{ top, height }}
        className={`rg-code absolute inset-x-0 overflow-hidden ${code.kind === "hunk" && !row.first ? "border-t border-divider" : ""}`}
      >
        {flash !== null && isHunk(row) && samePlace(placeOfRow(row), flash.place) && (
          <span aria-hidden className={`rg-reveal-layer pointer-events-none absolute inset-0 bg-selection ${flash.fading ? "opacity-0" : "opacity-60"}`} />
        )}
        <CodeRowView
          id={id}
          index={index}
          path={path}
          hunk={row.hunk}
          {...(code.kind === "hunk" ? { position: row.position, setSize: row.setSize } : {})}
          numbers={row.numbers}
          row={code}
          chosen={chosen.get(hunkKey(path, code.side, code.hunkIndex))}
          selectable={selectable(path, code.side)}
          current={index !== current ? null : code.kind === "hunk" ? "hunk" : (inside?.line ?? null)}
          blocked={ignoreWhitespace ? "Turn off “Ignore whitespace” to stage or discard parts of a file" : null}
          act={dispatch}
        />
      </div>
    );
  };

  return (
    <>
      <div
        ref={container}
        {...PAGE_SCROLLER}
        role="tree"
        aria-label="Changed files"
        aria-description="Up and down move, Right goes into a file, a hunk and a line, Left goes back. Space stages. s stages, u unstages and d discards where you are."
        tabIndex={0}
        aria-activedescendant={current >= 0 ? domId(current) : undefined}
        onKeyDown={onKeyDown}
        onContextMenu={onContextMenu}
        onScroll={onScroll}
        onWheel={() => {
          byHand.current = true;
        }}
        onPointerDownCapture={() => {
          byPointer.current = true;
          // It may be the scroll bar.
          byHand.current = true;
        }}
        onPointerUp={() => {
          byPointer.current = false;
        }}
        onPointerCancel={() => {
          byPointer.current = false;
        }}
        onBlur={() => {
          byPointer.current = false;
        }}
        onClickCapture={(event) => {
          byPointer.current = false;
          // Buttons in a row are gone or out of use while Git works: the keyboard stays with the list.
          if ((event.target as Element).closest("button, input") !== null) event.currentTarget.focus({ preventScroll: true });
        }}
        onFocus={(event) => {
          if (event.target === event.currentTarget && !byPointer.current && cursor.file < 0) selectFirstVisible();
        }}
        className="group/list rg-code relative h-full overflow-x-hidden overflow-y-auto overscroll-contain outline-none [overflow-anchor:none] [scrollbar-gutter:stable]"
      >
        <span ref={probe} aria-hidden className="invisible absolute top-0 left-0 whitespace-pre">
          {PROBE}
        </span>
        {rows.length === 0 ? (
          <p className="py-2 font-sans text-base text-fg-muted">{empty}</p>
        ) : (
          <div className="relative font-sans text-base" style={{ height: offsets.at(-1) }}>
            {shown.map(renderRow)}
          </div>
        )}
      </div>

      {menu !== null && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
      {discard !== null && (
        <ConfirmDialog title={discard.title} confirmLabel={discard.confirmLabel} destructive busy={staging.isPending} onCancel={() => setDiscard(null)} onConfirm={confirmDiscard}>
          <p>{discard.body}</p>
        </ConfirmDialog>
      )}
    </>
  );
}

const domId = (index: number): string => `change-${index}`;

/** Letters whose width is known: those of the code font. */
function isPlain(row: CodeRow): boolean {
  if (row.kind === "hunk") return true;
  const refs = row.kind === "line" ? [row] : [row.left, row.right];
  return refs.every((ref) => ref === null || (/^[\t\x20-\x7e]*$/.test(ref.line.content) && !ref.line.noNewlineAtEnd));
}
