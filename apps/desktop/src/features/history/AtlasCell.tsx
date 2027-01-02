import { memo } from "react";
import { NextLine, type GraphCellProps } from "./GraphCell";
import { atlasColor, atlasStop, laneCenterX, linesOf, type RowLines } from "./lines";

/** Side of a tile in `art/marks-*.png`: a column for every stop of the journey, and the three rows below. */
const TILE = 24;
const STATION = 0;
const MARK = 1;
const SMALL_STATION = 2;

/** Middle of the signs in the margin, left of all lanes. */
const MARGIN_X = 13;
const HEAD_SIGN = "M-4 -7h2v2h2v2h2v2h2v2h-2v2h-2v2h-2v2h-2z";
const MERGE_SIGN = "M-6 -6h4v4h-1v1h6v-1h-1v-4h4v4h-1v3h-4v2h1v4h-4v-4h1v-2h-4v-3h-1z";

interface AtlasCellProps extends GraphCellProps {
  /** A branch or a tag is here: it gets a station, other commits a small mark. */
  tip: boolean;
}

/** One row of the history as a journey in pixels: every lane is a stop between the sea and the stars. */
export const AtlasCell = memo(function AtlasCell({ row, above, below, width, height, laneWidth, head, open, next, top, tip }: AtlasCellProps) {
  const middle: number = height / 2;
  const x: number = laneCenterX(row.lane, laneWidth);
  const small: boolean = laneWidth <= 12;
  const { straight, bends }: RowLines = linesOf(row, above, below, height, laneWidth, true);
  const tile: number = tip ? (small ? SMALL_STATION : STATION) : MARK;
  return (
    <>
      <svg data-graph-cell aria-hidden width={width} height={height} fill="none" strokeWidth={2} className="relative block shrink-0 overflow-visible">
        {next !== undefined && <NextLine x={laneCenterX(0, laneWidth)} from={0} to={next === "full" ? height : middle} top={top} />}
        {/* Every line has an edge, which keeps it apart from the scenery and from the lines that it crosses. */}
        {bends.map(({ d, branch }, index) => (
          <g key={`${index}-${branch}`}>
            <path d={d} stroke="var(--rg-orbit-edge)" strokeWidth={4} />
            <path d={d} stroke={atlasColor(branch)} />
          </g>
        ))}
        {straight.length > 0 && <path d={straight.map(({ lane, from, to }) => `M${laneCenterX(lane, laneWidth)} ${from}V${to}`).join("")} stroke="var(--rg-orbit-edge)" strokeWidth={4} />}
        {straight.map(({ lane, from, to }, index) => (
          <path key={`${index}-${lane}`} d={`M${laneCenterX(lane, laneWidth)} ${from}V${to}`} stroke={atlasColor(lane)} />
        ))}
        {open && <path data-open className="rg-line-grow" style={{ transformOrigin: `${x}px ${middle}px` }} d={`M${x} ${middle}H${width}`} stroke={atlasColor(row.lane)} />}
        {open && <Corners x={x} y={middle} half={tip && !small ? 13 : 9} />}
        {(head || row.merge) && (
          <path
            data-sign={head ? "head" : "merge"}
            d={head ? HEAD_SIGN : MERGE_SIGN}
            transform={`translate(${MARGIN_X} ${middle})`}
            fill={head ? "var(--rg-accent)" : "var(--rg-text-secondary)"}
            stroke="var(--rg-orbit-edge)"
            paintOrder="stroke"
          />
        )}
        {row.root && !tip && <rect data-mark="root" x={x - 5} y={middle - 5} width={10} height={10} fill={atlasColor(row.lane)} stroke="var(--rg-orbit-edge)" paintOrder="stroke" />}
      </svg>
      {(!row.root || tip) && (
        <span
          aria-hidden
          data-mark={tip ? "station" : "commit"}
          className="rg-atlas-mark"
          style={{ left: x - TILE / 2, top: middle - TILE / 2, backgroundPosition: `${-atlasStop(row.lane) * TILE}px ${-tile * TILE}px` }}
        />
      )}
    </>
  );
});

/** Around the commit whose page is open, like the cursor of a game. */
function Corners({ x, y, half }: { x: number; y: number; half: number }) {
  const [left, right, top, bottom] = [x - half, x + half, y - half, y + half];
  const d: string = `M${left} ${top + 5}V${top}H${left + 5}M${right - 5} ${top}H${right}V${top + 5}M${right} ${bottom - 5}V${bottom}H${right - 5}M${left + 5} ${bottom}H${left}V${bottom - 5}`;
  return (
    <>
      <path d={d} stroke="var(--rg-orbit-edge)" strokeWidth={4} strokeLinecap="square" />
      <path d={d} stroke="var(--rg-text)" strokeLinecap="square" />
    </>
  );
}

/**
 * The world behind the lines. It is one picture that scrolls with the history
 * and ends where it began, so it goes on for as long as there are commits. A
 * short history shows as much of it as the window has room for.
 */
export function AtlasScene({ width }: { width: number }) {
  return <div aria-hidden data-atlas-scene className="rg-atlas-scene" style={{ width }} />;
}
