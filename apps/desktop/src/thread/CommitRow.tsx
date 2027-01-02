import { memo } from "react";
import type { HeadState, LogCommit, RefEntry } from "../services/types";
import type { NodeId } from "../stores/workspace";
import { AtlasCell } from "../features/history/AtlasCell";
import { GraphCell, type GraphCellProps } from "../features/history/GraphCell";
import type { GraphRow } from "../features/history/graphLayout";
import { branchInk } from "../features/history/lines";
import { RefNames } from "../features/history/RefNames";
import { formatAbsolute, formatRelative, isoTime } from "../features/history/time";

/** The part of a row that is highlighted: from the text to the edge, never the lines. Under a page nobody sees it, see `.rg-rail`. */
export function rowTone(focused: boolean, covered: boolean): string {
  if (covered) return "";
  return focused ? "bg-selection group-focus-visible/tree:outline-2 group-focus-visible/tree:-outline-offset-2 group-focus-visible/tree:outline-focus" : "group-hover/row:bg-hover";
}

interface CommitRowProps {
  /** DOM id, for aria-activedescendant. */
  id: string;
  node: NodeId;
  top: number;
  /** Document-space vertical offset used to keep `NextLine` dashes aligned across `NowRow` and commit rows. */
  graphTop?: number;
  height: number;
  /** Place in the thread, for screen readers: the next commit is number 1. */
  position: number;
  count: number;
  commit: LogCommit;
  graph: GraphRow | undefined;
  /** The same of the rows above and below. */
  above: GraphRow | undefined;
  below: GraphRow | undefined;
  /** Commits that the map leaves out below this one. */
  hidden: number;
  laneWidth: number;
  contentLeft: number;
  /** The history is drawn as the pixel atlas. */
  atlas: boolean;
  head: boolean;
  headState: HeadState | undefined;
  refs: RefEntry[] | undefined;
  map: boolean;
  /** The way to the next commit passes here. */
  next: "full" | "top" | undefined;
  /** Beside an open page there is only room for the summary. */
  narrow: boolean;
  /** A page is open, and everything but the lines is under it. */
  covered: boolean;
  focused: boolean;
  /** Of the day that somebody asked for. */
  marked: boolean;
  unfolded: boolean;
  onToggle: (id: NodeId) => void;
}

/** Characters of a commit's summary that stay beside its branches. */
const START = 8;

/** One commit of the thread. */
export const CommitRow = memo(function CommitRow({ id, node, top, graphTop, height, position, count, commit, graph, above, below, hidden, laneWidth, contentLeft, atlas, head, headState, refs, map, next, narrow, covered, focused, marked, unfolded, onToggle }: CommitRowProps) {
  const showMarked: boolean = marked && !covered && !focused;
  const detachedHere: boolean = headState?.kind === "detached" && headState.oid === commit.oid;
  const hasRefs: boolean = detachedHere || (refs !== undefined && refs.length > 0);
  const merge: boolean = commit.parents.length > 1;
  const label: string = [
    commit.summary,
    (refs ?? []).map((ref) => `${ref.kind === "local" ? "branch" : ref.kind === "remote" ? "remote branch" : "tag"} ${ref.shortName}`).join(", "),
    `by ${commit.authorName}`,
    formatRelative(commit.authorTime),
    commit.oid.slice(0, 7),
    merge ? "merge commit" : "",
    head ? "checked out" : "",
  ]
    .filter((part) => part !== "")
    .join(", ");
  const cell: GraphCellProps | null = graph === undefined ? null : { row: graph, above, below, width: contentLeft, height, laneWidth, head, open: unfolded, next, top: graphTop ?? top };
  return (
    <div
      id={id}
      data-row={node}
      role="treeitem"
      aria-level={1}
      aria-setsize={count}
      aria-posinset={position}
      aria-expanded={unfolded}
      aria-selected={focused}
      aria-label={label}
      title={covered ? commit.summary : undefined}
      onClick={() => onToggle(node)}
      style={{ top, height, contain: "layout style" }}
      className="group/row absolute right-0 left-0 cursor-default"
    >
      {cell !== null && (atlas ? <AtlasCell {...cell} tip={hasRefs || head} /> : <GraphCell {...cell} />)}
      <div className={`absolute inset-y-0 right-2 flex items-center gap-3 rounded-lg px-3 ${rowTone(focused, covered)} ${marked && !covered && focused ? "" : marked && !covered ? "group-hover/row:bg-selection" : ""}`} style={{ left: contentLeft - 12 }}>
        {/* Separate opacity layer fades the day highlight without affecting text contrast or layout. */}
        <span
          aria-hidden
          style={{ background: "var(--rg-fill)", opacity: showMarked ? 1 : 0 }}
          className={`pointer-events-none absolute inset-0 rounded-lg transition-opacity ${showMarked ? "bg-fill" : ""}`}
        />
        <span className={`rg-row-title relative truncate ${(map && !hasRefs) || merge ? "text-fg-secondary" : "text-fg"}`} style={{ minWidth: `${Math.min(commit.summary.length, START)}ch` }}>
          {commit.summary}
        </span>
        {hasRefs && (
          <span className="relative flex min-w-0">
            <RefNames refs={refs ?? []} head={headState} detachedHead={detachedHere} ink={branchInk(graph, atlas)} max={narrow ? 1 : map ? 3 : 2} />
          </span>
        )}
        {map && hidden > 0 && (
          // All of it or nothing: what has no room beside the first, empty part goes to a second line, and that one is cut off.
          <span className="relative flex h-[1lh] min-w-0 shrink-[20] flex-wrap overflow-hidden text-fg-muted max-[820px]:hidden">
            <span className="h-full w-px" />
            <span className="whitespace-nowrap">{hidden === 1 ? "1 commit" : `${hidden} commits`} in between</span>
          </span>
        )}
        {/* In a narrow window the columns go, the least important first. */}
        {!narrow && (
          <>
            <span className={`relative ml-auto w-32 shrink-0 truncate text-fg-secondary ${map ? "max-[1000px]:hidden" : "max-[760px]:hidden"}`} title={commit.authorEmail}>
              {commit.authorName}
            </span>
            <time dateTime={isoTime(commit.authorTime)} title={formatAbsolute(commit.authorTime)} className={`rg-figures relative w-33 shrink-0 truncate text-fg-muted ${map ? "max-[1000px]:ml-auto" : "max-[760px]:ml-auto"}`}>
              {formatRelative(commit.authorTime)}
            </time>
            <span className="relative w-14.5 shrink-0 font-mono text-[0.9em] text-fg-muted max-[680px]:hidden">{commit.oid.slice(0, 7)}</span>
          </>
        )}
      </div>
    </div>
  );
});
