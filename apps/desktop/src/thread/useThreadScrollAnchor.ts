import { useLayoutEffect, useRef, type RefObject } from "react";
import type { NodeId } from "../stores/workspace";
import type { ThreadRowModel } from "./threadModel";
import { computeThreadWindow, rowTop } from "./threadWindow";

interface UseThreadScrollAnchorOptions {
  container: RefObject<HTMLDivElement | null>;
  rows: readonly ThreadRowModel[];
  indexById: ReadonlyMap<NodeId, number>;
  view: string;
  searching: boolean;
  rowHeight: number;
  lead: number;
  viewport: number;
  focus: NodeId | null;
  focusIndex: number;
  unfolded: NodeId | null;
  ensureVisible: (index: number) => void;
  scrollBy: (distance: number) => void;
}

/** Keeps the user's visible commit anchored across prepends, density changes, focus moves, and viewport resizes. */
export function useThreadScrollAnchor({
  container,
  rows,
  indexById,
  view,
  searching,
  rowHeight,
  lead,
  viewport,
  focus,
  focusIndex,
  unfolded,
  ensureVisible,
  scrollBy,
}: UseThreadScrollAnchorOptions): void {
  // What a search finds is read from the top.
  const shownView = useRef<string>(view);
  useLayoutEffect(() => {
    if (shownView.current === view) return;
    shownView.current = view;
    if (searching && container.current !== null) container.current.scrollTop = 0;
  }, [view, searching, container]);

  // Preserve anchor across incoming rows and quiet/deep density switches (with neighbor OID fallback).
  const lastRows = useRef({ rows, view, rowHeight, lead });
  useLayoutEffect(() => {
    const before = lastRows.current;
    lastRows.current = { rows, view, rowHeight, lead };
    const scrollTop: number = container.current?.scrollTop ?? 0;
    const geometryChanged: boolean = before.rowHeight !== rowHeight || before.lead !== lead;
    if ((before.rows === rows && !geometryChanged) || before.view !== view || scrollTop < before.rowHeight + before.lead) return;
    const first: number = computeThreadWindow(before.rows.length, before.rowHeight, scrollTop, 0, 0, before.lead).start;
    const innerOffset: number = scrollTop - rowTop(first, before.rowHeight, before.lead);
    let foundIndex: number | undefined = indexById.get(before.rows[first]?.id ?? "");
    const exact: boolean = foundIndex !== undefined;
    if (foundIndex === undefined) {
      for (let delta = 1; delta < before.rows.length; delta += 1) {
        const after: number | undefined = indexById.get(before.rows[first + delta]?.id ?? "");
        if (after !== undefined) {
          foundIndex = after;
          break;
        }
        const prev: number | undefined = indexById.get(before.rows[first - delta]?.id ?? "");
        if (prev !== undefined) {
          foundIndex = prev;
          break;
        }
      }
    }
    if (foundIndex === undefined) return;
    const target: number = Math.max(0, rowTop(foundIndex, rowHeight, lead) + (exact ? innerOffset : 0));
    scrollBy(target - scrollTop);
  }, [rows, view, indexById, rowHeight, lead, scrollBy, container]);

  // The focused row comes into sight when the focus moves and when it opens, but never against someone who has scrolled since.
  const last = useRef<{ focus: NodeId | null; unfolded: NodeId | null; view: string }>({ focus: null, unfolded: null, view });
  useLayoutEffect(() => {
    const before = last.current;
    last.current = { focus, unfolded, view };
    if (focusIndex < 0 || (focus === before.focus && view === before.view && (unfolded === before.unfolded || unfolded === null))) return;
    ensureVisible(focusIndex);
  }, [focus, unfolded, view, focusIndex, ensureVisible]);

  // The activity list takes its height from the history: a focused row that was in sight stays in sight.
  const lastViewport = useRef<number>(viewport);
  useLayoutEffect(() => {
    const top: number = rowTop(focusIndex, rowHeight, lead) - (container.current?.scrollTop ?? 0);
    if (viewport < lastViewport.current && focusIndex >= 0 && top >= 0 && top < lastViewport.current) ensureVisible(focusIndex);
    lastViewport.current = viewport;
  }, [viewport, focusIndex, rowHeight, lead, ensureVisible, container]);
}
