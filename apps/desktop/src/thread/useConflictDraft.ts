import { useCallback, useMemo, useRef, useState } from "react";
import type { ConflictVersions } from "../services/types";
import { useUi } from "../stores/ui";
import {
  assemble,
  conflictCount,
  hasConflictMarkers,
  lineEnding,
  parseConflicts,
  plainBreaks,
  resolveBlock,
  sameConflicts,
  type BlockResolution,
  type Choice,
  type ConflictDraft,
  type ConflictSegment,
  type Segment,
} from "./conflicts";

const hasWork = (draft: ConflictDraft): boolean => draft.resolutions.size > 0 || draft.manual !== null;

/** Manages draft state, conflict parsing, block choices, and reset revisions for one conflicted file. */
export function useConflictDraft(repositoryId: number, path: string, versions: ConflictVersions) {
  const { ours, theirs, workingId, working } = versions;
  const stored: ConflictDraft | undefined = useUi((state) => state.conflictDrafts[repositoryId]?.[path]);
  const setDraft = useUi((state) => state.setConflictDraft);
  const [resetRevision, setResetRevision] = useState<number>(0);

  const fresh: ConflictDraft = useMemo(() => ({ workingId, working, resolutions: new Map(), manual: null }), [workingId, working]);
  /** The same choices for a conflict that was opened again: only Git's names for the sides are different. */
  const carried: ConflictDraft | null = useMemo(() => {
    if (stored === undefined || stored.workingId === workingId) return null;
    const sides = { ours, theirs };
    const now: Segment[] = parseConflicts(working, sides);
    return conflictCount(now) > 0 && sameConflicts(parseConflicts(stored.working, sides), now) ? { ...stored, workingId, working } : null;
  }, [stored, workingId, working, ours, theirs]);
  // Choices belong to the text they were made for. When the file changes on disk they are kept until the person decides.
  const outdated: boolean = stored !== undefined && stored.workingId !== workingId && carried === null && hasWork(stored);
  const draft: ConflictDraft = carried ?? (stored !== undefined && (outdated || stored.workingId === workingId) ? stored : fresh);
  const latest = useRef(draft);
  latest.current = draft;

  const change = useCallback((patch: Partial<ConflictDraft>): void => setDraft(repositoryId, path, { ...latest.current, ...patch }), [setDraft, repositoryId, path]);

  const segments: Segment[] = useMemo(() => parseConflicts(draft.working, { ours, theirs }), [draft.working, ours, theirs]);
  const conflicts: ConflictSegment[] = useMemo(() => segments.filter((segment) => segment.kind === "conflict"), [segments]);
  const usual = useMemo(() => lineEnding(draft.working), [draft.working]);
  const assembled: string = useMemo(() => assemble(segments, draft.resolutions, { ours, theirs }), [segments, draft.resolutions, ours, theirs]);

  const blocks: number = conflicts.length;
  const left: number = draft.manual === null ? blocks - draft.resolutions.size : 0;
  const shown: string = draft.manual?.text ?? assembled;
  const markersLeft: boolean = useMemo(() => hasConflictMarkers(shown), [shown]);

  const choose = useCallback(
    (index: number, choice: Choice): void => {
      const { resolutions } = latest.current;
      // "Edit" starts from what the block resolves to now.
      const from: string = choice === "custom" ? resolveBlock(conflicts[index] as ConflictSegment, resolutions.get(index) ?? { choice: "both" }, usual) : "";
      const next: BlockResolution = choice === "custom" ? { choice, typed: { text: plainBreaks(from), from } } : { choice };
      change({ resolutions: new Map(resolutions).set(index, next) });
    },
    [conflicts, usual, change],
  );

  const editBlock = useCallback(
    (index: number, text: string): void => {
      const { resolutions } = latest.current;
      const resolution: BlockResolution | undefined = resolutions.get(index);
      if (resolution?.choice === "custom") change({ resolutions: new Map(resolutions).set(index, { choice: "custom", typed: { ...resolution.typed, text } }) });
    },
    [change],
  );

  const resetDraft = useCallback((): void => {
    setDraft(repositoryId, path, fresh);
    setResetRevision((revision) => revision + 1);
  }, [setDraft, repositoryId, path, fresh]);

  return {
    draft,
    outdated,
    segments,
    conflicts,
    assembled,
    blocks,
    left,
    shown,
    markersLeft,
    ready: !markersLeft,
    resetRevision,
    change,
    choose,
    editBlock,
    resetDraft,
  };
}
