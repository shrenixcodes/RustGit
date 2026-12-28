import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { ContextMenu, type ContextMenuAt, type MenuItem } from "../components/Menu";
import { PAGE_SCROLLER } from "../components/scroller";
import { offsetsOf, rowAtOffset, useVirtualRows } from "../components/useVirtualRows";
import type { DiffLayout } from "../features/changes/diffModel";
import { PROBE, textRows, useCodeColumns } from "../features/changes/wrap";
import type { StagingRequest, useStaging } from "../services/queries";
import type { FileDiff, FileStatus, HunkAction, WorkingDiffSide } from "../services/types";
import { lineHeightFor, usePreferences, type Personality } from "../stores/preferences";
import { useWorkspace } from "../stores/workspace";
import { readingLine } from "./reading";
import { CodeRowView, FileRow, PlainRow, type ReviewCommand } from "./ReviewRow";
import { buildReviewRows, fileRowHeight, hunkKey, isNewFolder, placeOf, rowHeight, samePlace, stagedPaths, type CodeRow, type FileDiffs, type HunkPlace, type ReviewRow } from "./reviewRows";
import { useReviewDiffs } from "./useReviewDiffs";

/** A file that somebody asked for, outside of the list. `at` grows with every request. */
export interface Jump {
  path: string;
  at: number;
}

type HunkRow = Extract<ReviewRow, { kind: "code" }> & { row: Extract<CodeRow, { kind: "hunk" }> };

const isHunk = (row: ReviewRow | undefined): row is HunkRow => row?.kind === "code" && row.row.kind === "hunk";
const placeOfRow = (row: HunkRow): HunkPlace => placeOf(row.path, row.row.side, row.hunk);

interface PendingDiscard {
  title: string;
  body: string;
  confirmLabel: string;
  request: StagingRequest;
  /** Where to go on once it is gone. */
  next?: HunkPlace;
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

  // Lines that wrap are as high as the browser makes them; where they break is only estimated before.
  const measured = useMemo(() => new WeakMap<CodeRow, number>(), [columns, personality]);
  const [corrections, setCorrections] = useState<number>(0);
  const offsets = useMemo(
    () => offsetsOf(rows.map((row) => (row.kind === "code" ? measured.get(row.row) : undefined) ?? rowHeight(row, personality, columns))),
    [rows, personality, columns, measured, corrections],
  );
  const { start, end, ensureVisible } = useVirtualRows(container, rows, offsets);
  /** The name of a file stays at the top, over its diff. */
  const covered: number = fileRowHeight(personality);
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

  // Where the keyboard is: on the selected file, in one of its hunks, or on a line of that hunk.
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

  // While somebody scrolls, the file at the top is the one being read, and otherwise the one that has the keyboard.
  const byHand = useRef<boolean>(false);
  /** Files in a new folder are listed under its name. */
  const listed = (path: string): string => files.find((file) => isNewFolder(file) && path.startsWith(file.path))?.path ?? path;
  const onScroll = (): void => {
    const element: HTMLDivElement | null = container.current;
    if (element === null || !byHand.current || fileRows.length === 0) return;
    const line: number = readingLine(element.scrollTop, element.scrollHeight - element.clientHeight, element.clientHeight, covered);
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
    container.current.scrollTop = offsets[index] as number;
    container.current.focus({ preventScroll: true });
  }, [jump, rows, offsets, select]);

  const [discard, setDiscard] = useState<PendingDiscard | null>(null);
  const [menu, setMenu] = useState<ContextMenuAt | null>(null);

  // Chosen lines are numbers in one version of a diff: they go when it is read again.
  const [chosen, setChosen] = useState<ReadonlyMap<string, ReadonlySet<number>>>(new Map());
  /** The line that was chosen last: Shift chooses from there. */
  const anchor = useRef<{ key: string; line: number } | null>(null);
  const seenVersions = useRef<string>(versions);
  useEffect(() => {
    if (seenVersions.current === versions) return;
    const before: ReadonlySet<string> = new Set(seenVersions.current.split("\u0001"));
    const same: ReadonlySet<string> = new Set(versions.split("\u0001").filter((entry) => before.has(entry)).map((entry) => entry.slice(0, entry.lastIndexOf("\u0000"))));
    seenVersions.current = versions;
    setChosen((current) => {
      const kept = [...current].filter(([key]) => same.has(key.slice(0, key.lastIndexOf("\u0000"))));
      return kept.length === current.size ? current : new Map(kept);
    });
  }, [versions]);

  const diffFor = (path: string, side: WorkingDiffSide): FileDiff | undefined => diffs.get(path)?.diffs.find((diff) => diff.side === side);
  const selectable = (path: string, side: WorkingDiffSide): boolean => !ignoreWhitespace && diffFor(path, side)?.status === "modified";

  const choose = (index: number, line: number, extend: boolean): void => {
    const row: ReviewRow | undefined = rows[index];
    if (row?.kind !== "code" || !selectable(row.path, row.row.side)) return;
    const key: string = hunkKey(row.path, row.row.side, row.row.hunkIndex);
    const from: number | null = extend && anchor.current?.key === key ? anchor.current.line : null;
    anchor.current = { key, line };
    setChosen((current) => {
      const lines: Set<number> = new Set(current.get(key));
      if (from !== null) {
        for (let at = Math.min(from, line); at <= Math.max(from, line); at += 1) if (row.hunk.lines[at]?.kind !== "context") lines.add(at);
      } else if (!lines.delete(line)) lines.add(line);
      const next: Map<string, ReadonlySet<number>> = new Map(current);
      if (lines.size === 0) next.delete(key);
      else next.set(key, lines);
      return next;
    });
  };

  /** Diffs that are being read again are out of date: nothing may be staged or discarded from them. */
  const busy = (path: string): boolean => staging.isPending || diffs.get(path)?.held === true;

  // After a key, the hunk that is next must be on screen: the following key acts on it.
  const follow = useRef<boolean>(false);
  const show = (index: number): void => {
    const row: ReviewRow | undefined = rows[index];
    if (row?.kind !== "code") ensureVisible(index);
    else ensureVisible(index, isHunk(row) ? (linesOf(rows, index).at(-1)?.index ?? index) : index, covered);
  };
  useEffect(() => {
    if (!follow.current || cursor.hunk < 0 || busy(selected ?? "")) return;
    follow.current = false;
    show(cursor.hunk);
  });

  const runHunk = (row: HunkRow, action: HunkAction, only: number | null = null): void => {
    const { path, hunk } = row;
    const { side } = row.row;
    const diff: FileDiff | undefined = diffFor(path, side);
    if (diff === undefined || ignoreWhitespace || busy(path) || (action === "unstage") !== (side === "staged")) return;
    const picked: ReadonlySet<number> | undefined = chosen.get(hunkKey(path, side, row.row.hunkIndex));
    const lineIndices: number[] | null = picked !== undefined ? [...picked].sort((a, b) => a - b) : only === null ? null : [only];
    const request: StagingRequest = { kind: "hunk", path, originalPath: diff.originalPath, side, action, hunkId: hunk.id, lineIndices };
    const place: HunkPlace = placeOfRow(row);
    // A whole hunk leaves its side: go on with the next one below, never with one that was skipped.
    const below = hunkRows.map((index) => rows[index] as HunkRow).filter((other) => other.row.side === side);
    const next: HunkPlace = lineIndices !== null ? place : ((other) => (other === undefined ? place : placeOfRow(other)))(below[below.indexOf(row) + 1]);
    select(path);
    setInside({ hunk: place, line: null });
    if (action !== "discard") {
      staging.mutate(request, { onSuccess: () => goOn(next) });
      return;
    }
    const count: number = lineIndices?.length ?? 0;
    const what: string = count === 0 ? "hunk" : count === 1 ? "line" : `${count} lines`;
    setDiscard({
      title: count === 0 ? "Discard this hunk?" : count === 1 ? "Discard this line?" : `Discard these ${what}?`,
      body: `The ${what} in ${path} will be as ${diffFor(path, "staged") === undefined ? "in the last commit" : "staged"} again. Git keeps no copy of changes that were never committed or staged, so this cannot be undone.`,
      confirmLabel: `Discard ${what}`,
      request,
      next,
    });
  };
  const goOn = (place: HunkPlace): void => {
    select(place.path);
    setInside({ hunk: place, line: null });
  };

  // The question is about the hunk that was shown. When that hunk is gone, so is the question.
  const asked: StagingRequest | null = discard?.request ?? null;
  const askedDiffs: FileDiffs | undefined = asked?.kind === "hunk" ? diffs.get(asked.path) : undefined;
  const askedGone: boolean =
    asked?.kind === "hunk" &&
    !staging.isPending &&
    askedDiffs !== undefined &&
    !askedDiffs.held &&
    !askedDiffs.loading &&
    !askedDiffs.diffs.some((diff) => diff.side === asked.side && diff.hunks.some((hunk) => hunk.id === asked.hunkId));
  useEffect(() => {
    if (!askedGone) return;
    setDiscard(null);
    onOutdated();
  }, [askedGone, onOutdated]);

  const stageFile = (file: FileStatus): void => {
    if (file.conflicted) return;
    if (file.unstaged !== null) staging.mutate({ kind: "stage", paths: [file.path] });
    else if (file.staged !== null) staging.mutate({ kind: "unstage", paths: stagedPaths(file) });
  };
  const unstageFile = (file: FileStatus): void => {
    if (file.staged !== null) staging.mutate({ kind: "unstage", paths: stagedPaths(file) });
  };
  const discardFile = (file: FileStatus): void => {
    if (!file.conflicted && file.unstaged !== null) setDiscard(askToDiscard(file));
  };

  const toggle = (file: FileStatus): void => {
    select(file.path);
    setInside(null);
    if (file.conflicted) {
      onResolve(file.path);
      return;
    }
    // The name of a file whose beginning is out of sight stays where it was clicked.
    const top: number = offsets[rows.findIndex((row) => row.kind === "file" && row.file === file)] ?? 0;
    if (open.has(file.path) && container.current !== null && container.current.scrollTop > top) container.current.scrollTop = top;
    onToggle(file.path);
  };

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
        if (isHunk(row)) goOn(placeOfRow(row));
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
    goOn(placeOfRow(row));
    show(index as number);
  };
  const goToLine = (stop: { index: number; line: number } | undefined, extend: boolean = false): void => {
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
    const stops = linesOf(rows, cursor.hunk);
    const at: number = stops.findIndex(({ line }) => line === inside?.line);
    if (extend) {
      const key: string | null = keyOfHunk(rows[cursor.hunk]);
      if (anchor.current?.key !== key) choose(cursor.line, inside?.line as number, false);
      goToLine(stops[at + step], true);
      return;
    }
    if (stops[at + step] !== undefined) {
      goToLine(stops[at + step]);
      return;
    }
    // On into the next hunk that has lines to choose.
    const index: number | undefined = hunkRows[hunkRows.indexOf(cursor.hunk) + step];
    const row: ReviewRow | undefined = rows[index ?? -1];
    if (index !== undefined && isHunk(row) && selectable(row.path, row.row.side)) goToLine(linesOf(rows, index).at(step === 1 ? 0 : -1));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // Enter and Space on a button press that button.
    if ((event.key === "Enter" || event.key === " ") && event.target !== event.currentTarget) return;
    const level: "file" | "hunk" | "line" = cursor.line >= 0 ? "line" : cursor.hunk >= 0 ? "hunk" : "file";
    const fileRow: ReviewRow | undefined = rows[cursor.file];
    const file: FileStatus | undefined = fileRow?.kind === "file" ? fileRow.file : undefined;
    const hunkRow: ReviewRow | undefined = rows[cursor.hunk];
    const hunk: HunkRow | null = isHunk(hunkRow) ? hunkRow : null;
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
        else if (level === "hunk" && hunk !== null && selectable(hunk.path, hunk.row.side)) goToLine(linesOf(rows, cursor.hunk)[0]);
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
        if (hunk !== null) runHunk(hunk, "discard", line);
        else if (file !== undefined && !spent) discardFile(file);
        break;
      case "Delete":
        if (file !== undefined) discardFile(file);
        break;
      case "Escape":
        if (chosen.size > 0) {
          setChosen(new Map());
          anchor.current = null;
        } else if (level === "line") goToHunk(cursor.hunk);
        else return; // The thread closes the changes.
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  };
  /** To the first hunk of an open file, or the first file of an open folder. */
  const goInto = (index: number): void => {
    const row: ReviewRow | undefined = rows[index];
    if (row?.kind !== "file") return;
    if (isNewFolder(row.file)) goToFile(rows[index + 1]?.kind === "file" ? index + 1 : undefined);
    else goToHunk(hunkRows.find((hunk) => hunk > index && hunk < row.end));
  };

  /** The list was reached with the keyboard: start with what is on screen, without moving it. */
  const byPointer = useRef<boolean>(false);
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
    const at = keyboard ? { x: rect.left + 40, y: Math.min(rect.bottom, rect.top + covered) } : { x: event.clientX, y: event.clientY };
    if (row.kind === "file") {
      select(row.file.path);
      setInside(null);
      setMenu({ label: row.file.path, at, items: fileItems(row.file) });
    } else if (row.kind === "code") {
      const hunk: ReviewRow | undefined = rows[hunkRows.filter((other) => other <= index).at(-1) ?? -1];
      if (isHunk(hunk)) setMenu({ label: `Hunk in ${row.path}`, at, items: hunkItems(hunk) });
    }
  };
  const fileItems = (file: FileStatus): MenuItem[] => {
    const root: string | null = useWorkspace.getState().activeRepositoryPath;
    const items: Array<MenuItem | false> = [
      file.conflicted && { id: "resolve", label: "Resolve…", hint: "Enter", run: () => onResolve(file.path) },
      !file.conflicted && file.unstaged !== null && { id: "stage", label: "Stage", hint: "s", run: () => stageFile(file) },
      !file.conflicted && file.staged !== null && { id: "unstage", label: "Unstage", hint: "u", run: () => unstageFile(file) },
      !file.conflicted && { id: "open", label: open.has(file.path) ? "Close" : "Open", hint: "Enter", run: () => toggle(file) },
      { id: "copy", label: "Copy path", group: true, run: () => void navigator.clipboard?.writeText(file.path) },
      root !== null && { id: "copy-full", label: "Copy full path", run: () => void navigator.clipboard?.writeText(`${root.replace(/[\\/]$/, "")}/${file.path}`.replaceAll("/", root.includes("\\") ? "\\" : "/")) },
      !file.conflicted &&
        file.unstaged !== null && {
          id: "discard",
          label: file.unstaged === "untracked" ? "Delete…" : "Discard changes…",
          hint: "Delete",
          group: true,
          destructive: true,
          run: () => discardFile(file),
        },
    ];
    return items.filter((item) => item !== false);
  };
  const hunkItems = (row: HunkRow): MenuItem[] => {
    const count: number = chosen.get(hunkKey(row.path, row.row.side, row.row.hunkIndex))?.size ?? 0;
    const what: string = count === 0 ? "hunk" : count === 1 ? "1 line" : `${count} lines`;
    if (row.row.side === "staged") return [{ id: "unstage", label: `Unstage ${what}`, hint: "u", disabled: ignoreWhitespace, run: () => runHunk(row, "unstage") }];
    return [
      { id: "stage", label: `Stage ${what}`, hint: "s", disabled: ignoreWhitespace, run: () => runHunk(row, "stage") },
      { id: "discard", label: `Discard ${what}…`, hint: "d", group: true, destructive: true, disabled: ignoreWhitespace, run: () => runHunk(row, "discard") },
    ];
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
      return (
        <div key={row.key} style={{ top, height: (offsets[row.end] as number) - top }} className="pointer-events-none absolute inset-x-0 z-10">
          <div data-index={index} style={{ height }} className={`pointer-events-auto bg-canvas ${row.open ? "sticky top-0" : ""}`}>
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
        <CodeRowView
          id={id}
          index={index}
          path={path}
          hunk={row.hunk}
          position={row.position}
          setSize={row.setSize}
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
        onClickCapture={(event) => {
          byPointer.current = false;
          // Buttons in a row are gone or out of use while Git works: the keyboard stays with the list.
          if ((event.target as Element).closest("button, input") !== null) event.currentTarget.focus({ preventScroll: true });
        }}
        onFocus={(event) => {
          if (event.target === event.currentTarget && !byPointer.current && cursor.file < 0) selectFirstVisible();
        }}
        className="group/list rg-code relative h-full overflow-x-hidden overflow-y-auto overscroll-contain outline-none [overflow-anchor:none]"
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
        <ConfirmDialog
          title={discard.title}
          confirmLabel={discard.confirmLabel}
          destructive
          busy={staging.isPending}
          onCancel={() => setDiscard(null)}
          onConfirm={() =>
            staging.mutate(discard.request, {
              onSuccess: () => discard.next !== undefined && goOn(discard.next),
              onSettled: () => setDiscard(null),
            })
          }
        >
          <p>{discard.body}</p>
        </ConfirmDialog>
      )}
    </>
  );
}

const domId = (index: number): string => `change-${index}`;

/** Lines of the hunk at `index` that were added or removed, and the rows they are in, from the first line to the last. */
function linesOf(rows: readonly ReviewRow[], index: number): Array<{ index: number; line: number }> {
  const out: Array<{ index: number; line: number }> = [];
  for (let at = index + 1; at < rows.length; at += 1) {
    const row: ReviewRow | undefined = rows[at];
    if (row?.kind !== "code" || row.row.kind === "hunk") break;
    const refs = row.row.kind === "line" ? [row.row] : [row.row.left, row.row.right];
    for (const ref of refs) if (ref !== null && ref.line.kind !== "context") out.push({ index: at, line: ref.lineIndex });
  }
  return out.sort((a, b) => a.line - b.line);
}

const keyOfHunk = (row: ReviewRow | undefined): string | null => (isHunk(row) ? hunkKey(row.path, row.row.side, row.row.hunkIndex) : null);

/** Whether a hunk of the same file comes before a place where none is any more. */
function isBefore(row: HunkRow, place: HunkPlace): boolean {
  if (row.path !== place.path) return false;
  if (row.row.side !== place.side) return row.row.side === "staged";
  return placeOfRow(row).line <= place.line;
}

/** The row of the new folder that a file is in. */
function folderOf(rows: readonly ReviewRow[], index: number): number | undefined {
  for (let at = index; at >= 0; at -= 1) {
    const row: ReviewRow | undefined = rows[at];
    if (row?.kind === "file" && !row.nested) return at;
  }
  return undefined;
}

/** Letters whose width is known: those of the code font. */
function isPlain(row: CodeRow): boolean {
  if (row.kind === "hunk") return true;
  const refs = row.kind === "line" ? [row] : [row.left, row.right];
  return refs.every((ref) => ref === null || (/^[\t\x20-\x7e]*$/.test(ref.line.content) && !ref.line.noNewlineAtEnd));
}

function askToDiscard(file: FileStatus): PendingDiscard {
  const request: StagingRequest = { kind: "discard", paths: [file.path] };
  if (isNewFolder(file)) {
    return {
      title: "Delete this new folder?",
      body: `${file.path} and everything in it was never committed. It will be deleted from the disk, and Git cannot bring it back.`,
      confirmLabel: "Delete folder",
      request,
    };
  }
  if (file.unstaged === "untracked") {
    return {
      title: "Delete this new file?",
      body: `${file.path} was never committed. It will be deleted from the disk, and Git cannot bring it back.`,
      confirmLabel: "Delete file",
      request,
    };
  }
  return {
    title: "Discard the changes in this file?",
    body:
      file.staged !== null
        ? `${file.path} will be as staged again. What is staged stays; everything else in it cannot be brought back.`
        : `${file.path} will be as in the last commit again. Git keeps no copy of changes that were never committed or staged, so this cannot be undone.`,
    confirmLabel: "Discard changes",
    request,
  };
}
