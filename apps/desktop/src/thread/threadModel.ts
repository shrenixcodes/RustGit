import { useMemo, useRef } from "react";
import type { HeadState, LogCommit, LogPage, RefEntry } from "../services/types";
import { LOOSE_END, commitNode, mapNode, oidOf, type NodeId } from "../stores/workspace";
import { initialLayoutState, layoutCommits, type GraphRow } from "../features/history/graphLayout";
import { HistoryLayoutCache, type LaidOutHistory } from "../features/history/historyLayout";
import { refsByCommit } from "../features/history/RefNames";
import { condenseHistory } from "./condense";

export interface CommitRowModel {
  kind: "commit";
  id: NodeId;
  commit: LogCommit;
  /** Absent for search results, which are no connected history. */
  graph: GraphRow | undefined;
  /** Commits that the map leaves out below this one. */
  hidden: number;
}

/** The first row is the next commit, except among search results; every other one is a commit, newest first. */
export type ThreadRowModel = { kind: "now"; id: NodeId } | CommitRowModel;

export interface ThreadModel {
  rows: readonly ThreadRowModel[];
  indexById: ReadonlyMap<NodeId, number>;
  refs: ReadonlyMap<string, RefEntry[]>;
  /** Lanes side by side, at the widest place. */
  lanes: number;
  /** Commits that are loaded, whether the map shows them or not. */
  loaded: number;
  /** Row of the commit that is checked out; -1 when it is not shown. */
  headIndex: number;
  /** Whether the underlying loaded history contains `oid`, even if the map hides it. */
  hasOid: (oid: string) => boolean;
  nodeFor: (oid: string) => NodeId;
  /** The same commit in the other view. The map leaves out plain commits: the next one below stands for them. */
  counterpartOf: (node: NodeId) => NodeId | null;
}

interface ThreadSource {
  pages: readonly LogPage[];
  refs: readonly RefEntry[];
  head: HeadState | undefined;
  headOid: string | null;
  /** Only branches, tags, forks and merges instead of every commit. */
  map: boolean;
  searching: boolean;
}

/** Turns what was read from Git into rows. Pages that did not change keep their layout. */
export function useThreadModel({ pages, refs, head, headOid, map, searching }: ThreadSource): ThreadModel {
  const cache = useRef<HistoryLayoutCache>(new HistoryLayoutCache());
  const history: LaidOutHistory = useMemo(() => cache.current.update(pages, headOid, !searching), [pages, headOid, searching]);
  const refMap = useMemo(() => refsByCommit(refs, head), [refs, head]);

  return useMemo(() => {
    const rows: ThreadRowModel[] = searching ? [] : [{ kind: "now", id: LOOSE_END }];
    let lanes: number = Math.max(1, history.maxLanes);
    if (map) {
      const important: Set<string> = new Set(refMap.keys());
      if (headOid !== null) important.add(headOid);
      const condensed = condenseHistory(history.commits, important);
      const graph: GraphRow[] = layoutCommits(condensed, initialLayoutState(headOid)).rows;
      lanes = 1;
      condensed.forEach((node, index) => {
        const commit = history.commits[history.indexByOid.get(node.oid) as number] as LogCommit;
        lanes = Math.max(lanes, graph[index]?.width ?? 1);
        rows.push({ kind: "commit", id: mapNode(node.oid), commit, graph: graph[index], hidden: node.hidden });
      });
    } else {
      history.commits.forEach((commit, index) => rows.push({ kind: "commit", id: commitNode(commit.oid), commit, graph: searching ? undefined : history.rows[index], hidden: 0 }));
    }
    const indexById: Map<NodeId, number> = new Map(rows.map((row, index) => [row.id, index]));
    const nodeFor = (oid: string): NodeId => (map ? mapNode(oid) : commitNode(oid));
    const commitAt = (oid: string | undefined): LogCommit | undefined => {
      const index: number | undefined = oid === undefined ? undefined : history.indexByOid.get(oid);
      return index === undefined ? undefined : history.commits[index];
    };
    return {
      rows,
      indexById,
      refs: refMap,
      lanes,
      loaded: history.commits.length,
      headIndex: headOid === null ? -1 : (indexById.get(nodeFor(headOid)) ?? -1),
      hasOid: (oid) => history.indexByOid.has(oid),
      nodeFor,
      counterpartOf: (node) => {
        const oid: string | null = oidOf(node);
        if (oid === null || node === nodeFor(oid)) return null;
        let commit: LogCommit | undefined = commitAt(oid);
        while (map && commit !== undefined && !indexById.has(mapNode(commit.oid))) commit = commitAt(commit.parents[0]);
        return commit === undefined || !indexById.has(nodeFor(commit.oid)) ? null : nodeFor(commit.oid);
      },
    };
  }, [history, refMap, headOid, map, searching]);
}
