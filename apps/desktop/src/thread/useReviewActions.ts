import { useEffect, useState } from "react";
import type { ContextMenuAt, MenuItem } from "../components/Menu";
import type { StagingRequest, useStaging } from "../services/queries";
import type { FileDiff, FileStatus, HunkAction, WorkingDiffSide } from "../services/types";
import { useWorkspace } from "../stores/workspace";
import { hunkKey, isNewFolder, stageFile as buildStageRequest, stagedPaths, type FileDiffs, type HunkPlace, type ReviewRow } from "./reviewRows";
import { placeOfRow, type HunkRow } from "./useReviewCursor";

export interface PendingDiscard {
  title: string;
  body: string;
  confirmLabel: string;
  request: StagingRequest;
  /** Where to go on once it is gone. */
  next?: HunkPlace;
}

interface UseReviewActionsOptions {
  rows: readonly ReviewRow[];
  hunkRows: readonly number[];
  diffs: ReadonlyMap<string, FileDiffs>;
  open: ReadonlySet<string>;
  ignoreWhitespace: boolean;
  staging: ReturnType<typeof useStaging>;
  chosen: ReadonlyMap<string, ReadonlySet<number>>;
  diffFor: (path: string, side: WorkingDiffSide) => FileDiff | undefined;
  busy: (path: string) => boolean;
  select: (path: string) => void;
  goOn: (place: HunkPlace, flash?: boolean) => void;
  toggle: (file: FileStatus) => void;
  onResolve: (path: string) => void;
  onOutdated: () => void;
}

/** Manages file/hunk staging, discard confirmation dialogs, and context menus for `ReviewList`. */
export function useReviewActions({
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
}: UseReviewActionsOptions) {
  const [discard, setDiscard] = useState<PendingDiscard | null>(null);
  const [menu, setMenu] = useState<ContextMenuAt | null>(null);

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
    if (action !== "discard") {
      goOn(place, false);
      staging.mutate(request, { onSuccess: () => goOn(next, true) });
      return;
    }
    const count: number = lineIndices?.length ?? 0;
    const what: string = count === 0 ? "hunk" : count === 1 ? "line" : `${count} lines`;
    // Wait until discard is confirmed before moving cursor state into the hunk.
    setDiscard({
      title: count === 0 ? "Discard this hunk?" : count === 1 ? "Discard this line?" : `Discard these ${what}?`,
      body: `The ${what} in ${path} will be as ${diffFor(path, "staged") === undefined ? "in the last commit" : "staged"} again. Git keeps no copy of changes that were never committed or staged, so this cannot be undone.`,
      confirmLabel: `Discard ${what}`,
      request,
      next,
    });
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
    const request: StagingRequest | null = buildStageRequest(file);
    if (request !== null) staging.mutate(request);
  };
  const unstageFile = (file: FileStatus): void => {
    if (file.staged !== null) staging.mutate({ kind: "unstage", paths: stagedPaths(file) });
  };
  const discardFile = (file: FileStatus): void => {
    if (!file.conflicted && file.unstaged !== null) setDiscard(askToDiscard(file));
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

  return {
    discard,
    setDiscard,
    menu,
    setMenu,
    runHunk,
    stageFile,
    unstageFile,
    discardFile,
    fileItems,
    hunkItems,
    confirmDiscard: () => {
      if (discard === null) return;
      const targetPath: string = discard.request.kind === "hunk" ? discard.request.path : "paths" in discard.request ? (discard.request.paths[0] ?? "") : "";
      if (targetPath !== "") select(targetPath);
      staging.mutate(discard.request, {
        onSuccess: () => discard.next !== undefined && goOn(discard.next, true),
        onSettled: () => setDiscard(null),
      });
    },
  };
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
