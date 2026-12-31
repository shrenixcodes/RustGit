import { useEffect, useRef, useState, type RefObject } from "react";
import { notify } from "../stores/notices";
import { usePreferences } from "../stores/preferences";
import { useUi, type DayBounds } from "../stores/ui";
import { mapNode, oidOf, type NodeId } from "../stores/workspace";
import type { ThreadModel, ThreadRowModel } from "./threadModel";
import { rowTop } from "./threadWindow";

/** Loading pages to reveal a commit stops after this many commits. */
const REVEAL_LIMIT = 20_000;

export const isWithinDay = (seconds: number, { start, end }: DayBounds): boolean => seconds >= start && seconds < end;

interface UseThreadRevealOptions {
  container: RefObject<HTMLDivElement | null>;
  model: ThreadModel;
  rows: readonly ThreadRowModel[];
  indexById: ReadonlyMap<NodeId, number>;
  loaded: number;
  headOid: string | null;
  zoom: "thread" | "map";
  map: boolean;
  searching: boolean;
  search: string;
  debounced: string;
  focus: NodeId | null;
  focusIndex: number;
  unfolded: NodeId | null;
  unfoldedIndex: number;
  rowHeight: number;
  lead: number;
  hasNextPage: boolean;
  isFetching: boolean;
  isFetchingNextPage: boolean;
  isFetchNextPageError: boolean;
  fetchNextPage: () => unknown;
  setDebounced: (value: string) => void;
  setFocus: (node: NodeId) => void;
  unfold: (node: NodeId | null) => void;
  scrollBy: (distance: number) => void;
  onProgrammaticUnfold: () => void;
}

/** Coordinates reveal-by-OID paging, day highlight marks, and map/search node reconciliation. */
export function useThreadReveal({
  container,
  model,
  rows,
  indexById,
  loaded,
  headOid,
  zoom,
  map,
  searching,
  search,
  debounced,
  focus,
  focusIndex,
  unfolded,
  unfoldedIndex,
  rowHeight,
  lead,
  hasNextPage,
  isFetching,
  isFetchingNextPage,
  isFetchNextPageError,
  fetchNextPage,
  setDebounced,
  setFocus,
  unfold,
  scrollBy,
  onProgrammaticUnfold,
}: UseThreadRevealOptions) {
  const [reveal, setReveal] = useState<{ oid: string; open: boolean; day?: DayBounds | undefined } | null>(null);
  /** The day whose commits are marked, until somebody goes on to another one. */
  const [marked, setMarked] = useState<DayBounds | null>(null);

  // After switching between history and map, keep the same commit open when the
  // other view shows it too; otherwise close what is not there any more.
  const wasSearching = useRef<boolean>(searching);
  useEffect(() => {
    if (unfolded === null || unfoldedIndex >= 0 || loaded === 0 || reveal !== null || wasSearching.current !== searching) return;
    const oid: string | null = oidOf(unfolded);
    const same: NodeId | null = oid === null ? null : model.nodeFor(oid);
    onProgrammaticUnfold();
    unfold(same !== null && indexById.has(same) ? same : null);
  }, [unfolded, unfoldedIndex, loaded, reveal, searching, indexById, model, unfold, onProgrammaticUnfold]);

  useEffect(() => {
    if (focus === null || indexById.has(focus) || loaded === 0) return;
    const counterpart: NodeId | null = model.counterpartOf(focus);
    if (counterpart !== null) setFocus(counterpart);
  }, [focus, indexById, loaded, model, setFocus]);

  // Whoever searches wants to see what is found, and once the search is gone, that among its neighbours.
  useEffect(() => {
    const before: boolean = wasSearching.current;
    wasSearching.current = searching;
    if (before === searching) return;
    if (searching) {
      onProgrammaticUnfold();
      unfold(null);
      return;
    }
    const oid: string | null = oidOf(unfolded ?? focus);
    if (oid === null) return;
    // Avoid triggering a 20k-commit reveal loop in map mode for commits condensed out of the map.
    const mayExistOnMap: boolean = zoom !== "map" || indexById.has(mapNode(oid)) || model.refs.has(oid) || oid === headOid;
    if (mayExistOnMap) {
      setReveal((current) => current ?? { oid, open: unfolded !== null });
    }
  }, [searching, focus, unfolded, unfold, zoom, indexById, model.refs, headOid, onProgrammaticUnfold]);

  // Page in history until a requested commit is loaded (bounded).
  useEffect(() => {
    if (reveal === null || debounced !== search.trim()) return;
    const node: NodeId = model.nodeFor(reveal.oid);
    if (indexById.has(node)) {
      if (reveal.open) {
        onProgrammaticUnfold();
        unfold(node);
      } else {
        setFocus(node);
      }
      if (reveal.day !== undefined) {
        setMarked(reveal.day);
        // Keep `NowRow` intact when the requested day starts on the first commit row.
        const index: number = indexById.get(node) as number;
        const target: number = index <= 1 ? 0 : rowTop(index, rowHeight, lead) - rowHeight;
        scrollBy(target - (container.current?.scrollTop ?? 0));
      }
      setReveal(null);
    } else if (map && model.hasOid(reveal.oid)) {
      // Loaded history already contains the commit, so the condensed map intentionally hides it.
      const counterpart: NodeId | null = model.counterpartOf(node);
      if (counterpart !== null) setFocus(counterpart);
      setReveal(null);
    } else if (hasNextPage && loaded < REVEAL_LIMIT && !isFetchNextPageError) {
      if (!isFetchingNextPage) void fetchNextPage();
    } else if (!isFetching) {
      notify(`${reveal.oid.slice(0, 7)} is not among the first ${loaded.toLocaleString("en")} commits.`, { tone: "attention" });
      setReveal(null);
    }
  }, [
    reveal,
    debounced,
    search,
    model,
    indexById,
    map,
    hasNextPage,
    loaded,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
    isFetching,
    setFocus,
    unfold,
    rowHeight,
    lead,
    scrollBy,
    container,
    onProgrammaticUnfold,
  ]);

  // Asked for here or elsewhere. Neither the map nor search results show every commit.
  const asked = useUi((state) => state.reveal);
  useEffect(() => {
    if (asked === null) return;
    usePreferences.getState().setZoom(asked.on);
    setDebounced("");
    if (asked.day !== undefined) {
      onProgrammaticUnfold();
      unfold(null);
    }
    setReveal({ oid: asked.oid, open: asked.day === undefined, day: asked.day });
    useUi.setState({ reveal: null });
  }, [asked, unfold, setDebounced, onProgrammaticUnfold]);

  const focused: ThreadRowModel | undefined = rows[focusIndex];
  const strayed: boolean = marked !== null && !(focused?.kind === "commit" && isWithinDay(focused.commit.authorTime, marked));
  useEffect(() => {
    if (strayed) setMarked(null);
  }, [strayed]);

  return { marked };
}
