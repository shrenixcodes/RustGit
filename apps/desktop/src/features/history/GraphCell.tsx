import { memo } from "react";
import type { GraphRow } from "./graphLayout";
import { laneCenterX, laneColor, lineSizes, linesOf, type LineSizes, type RowLines } from "./lines";

export interface GraphCellProps {
  row: GraphRow;
  /** The rows above and below, for the lines that go over to another lane between them. */
  above: GraphRow | undefined;
  below: GraphRow | undefined;
  /** Up to the text, or to the page that is open. */
  width: number;
  height: number;
  laneWidth: number;
  /** The commit that is checked out. */
  head: boolean;
  /** Its page is open. */
  open: boolean;
  /**
   * The way to the next commit, which is not made yet: "full" in rows between
   * it and the one that is checked out, "top" in the row of that one.
   */
  next?: "full" | "top" | undefined;
  /** Where the row is, so that the dashes of that way go on from row to row. */
  top: number;
}

/** One row of the lines of the history, with the ring of its commit. */
export const GraphCell = memo(function GraphCell({ row, above, below, width, height, laneWidth, head, open, next, top }: GraphCellProps) {
  const sizes: LineSizes = lineSizes(height, laneWidth);
  const x = (lane: number): number => laneCenterX(lane, laneWidth);
  const middle: number = height / 2;
  const { straight, bends }: RowLines = linesOf(row, above, below, height, laneWidth);
  return (
    <svg data-graph-cell aria-hidden width={width} height={height} fill="none" strokeWidth={sizes.line} className="block shrink-0 overflow-visible">
      {next !== undefined && <NextLine x={x(0)} from={0} to={next === "full" ? height : middle} top={top} />}
      {bends.map((line, index) => (
        <path key={`${index}-${line.lane}`} d={line.d} stroke={laneColor(line.color)} />
      ))}
      {straight.map(({ lane, color, from, to }, index) => (
        <path key={`${index}-${lane}`} d={`M${x(lane)} ${from}V${to}`} stroke={laneColor(color)} />
      ))}
      {open && (
        <path
          data-open
          className="rg-line-grow"
          style={{ transformOrigin: `${x(row.lane)}px ${middle}px` }}
          d={`M${x(row.lane)} ${middle}H${width}`}
          stroke={laneColor(row.color)}
        />
      )}
      <Ring x={x(row.lane)} y={middle} row={row} head={head} open={open} sizes={sizes} />
    </svg>
  );
});

/** What a commit is can be seen by its ring: small, with a wide hole for a merge, filled for the first one, with a light for the one that is checked out. */
export function Ring({ x, y, row, head, open, sizes }: { x: number; y: number; row: GraphRow; head: boolean; open: boolean; sizes: LineSizes }) {
  const kind: string = head ? "head" : row.merge ? "merge" : row.root ? "root" : "commit";
  const [radius, hole] = head ? [sizes.head, sizes.light] : open ? [sizes.open, sizes.openHole] : [sizes.ring, row.merge ? sizes.mergeHole : row.root ? 0 : sizes.hole];
  return (
    <g data-mark={kind} strokeWidth={0}>
      <circle cx={x} cy={y} r={radius} fill={laneColor(row.color)} />
      {hole > 0 && <circle cx={x} cy={y} r={hole} fill={head ? "var(--rg-accent)" : "var(--rg-surface)"} />}
    </g>
  );
}

/** Length of a dash and of the gap after it. */
const DASH = 4;

export function NextLine({ x, from, to, top }: { x: number; from: number; to: number; top: number }) {
  return <path data-next d={`M${x} ${from}V${to}`} stroke="var(--rg-next)" strokeWidth={DASH} strokeDasharray={`${DASH} ${DASH}`} strokeDashoffset={(top + from) % (2 * DASH)} />;
}

interface NextCommitProps {
  /** Up to the text, or to the page that is open. */
  width: number;
  height: number;
  laneWidth: number;
  /** It follows a commit. The first one of a repository follows nothing. */
  linked: boolean;
  open: boolean;
  /** In the pixel atlas it is an empty block. */
  atlas?: boolean;
}

/** The place of the next commit: an empty ring, and dashes on the way to it. */
export const NextCommit = memo(function NextCommit({ width, height, laneWidth, linked, open, atlas = false }: NextCommitProps) {
  const x: number = laneCenterX(0, laneWidth);
  const y: number = height / 2;
  const radius: number = open ? 9 : laneWidth <= 12 ? 5 : 6.5;
  return (
    <svg data-next-commit aria-hidden width={width} height={height} fill="none" className="pointer-events-none absolute top-0 left-0 overflow-visible">
      {linked && <NextLine x={x} from={Math.ceil(y + radius)} to={height} top={0} />}
      {open && <path data-open d={`M${x + radius} ${y}H${width}`} stroke="var(--rg-next)" strokeWidth={DASH} strokeDasharray={`${DASH} ${DASH}`} />}
      {atlas ? (
        <rect x={x - radius} y={y - radius} width={2 * radius} height={2 * radius} stroke="var(--rg-next)" strokeWidth={3} fill={open ? "var(--rg-accent)" : "var(--rg-surface)"} />
      ) : (
        <circle cx={x} cy={y} r={radius} stroke="var(--rg-next)" strokeWidth={3} fill={open ? "var(--rg-accent)" : "var(--rg-surface)"} />
      )}
    </svg>
  );
});
