import { LANE_COLORS, type GraphRow, type LaneLine } from "./graphLayout";

/** Geometry of the lines of the history: solid ones, with a ring for every commit. */

export interface LineSizes {
  /** Thickness of a line. */
  line: number;
  /** Radius of a commit, and of the hole in it; a merge has a larger one. */
  ring: number;
  hole: number;
  mergeHole: number;
  /** The commit that is checked out, and the light in it. */
  head: number;
  light: number;
  /** A commit whose page is open. */
  open: number;
  openHole: number;
}

const QUIET: LineSizes = { line: 4.5, ring: 7, hole: 2.6, mergeHole: 4.2, head: 11, light: 6, open: 10, openHole: 5 };
const DENSE: LineSizes = { line: 3.5, ring: 5.5, hole: 2, mergeHole: 3.4, head: 9, light: 4.8, open: 8, openHole: 4 };
const NARROW: LineSizes = { line: 3, ring: 4.6, hole: 1.6, mergeHole: 2.8, head: 7.5, light: 4, open: 6.5, openHole: 3.2 };

/** Everything is smaller in low rows, and where lanes stand close together. */
export function lineSizes(rowHeight: number, laneWidth: number): LineSizes {
  return laneWidth <= 12 ? NARROW : rowHeight < 32 || laneWidth < 20 ? DENSE : QUIET;
}

/** Lanes beyond this share one more column at the edge; the graph never grows wider. */
export const MAX_DRAWN_LANES = 16;

/** Where lane 0 runs, from the left edge of the sheet. */
const FIRST_LANE_X = 34;
/** Room between the last lane and the text. */
const AFTER_LANES = 30;
/** Text starts no further left than this, so that few branches or many do not move it. */
const MIN_CONTENT_LEFT = 104;

/** Lanes stand closer together when there are many. */
export function laneWidthFor(lanes: number): number {
  return lanes <= 4 ? 20 : lanes <= 8 ? 16 : 12;
}

/** X of a lane's line. */
export function laneCenterX(lane: number, laneWidth: number): number {
  return FIRST_LANE_X + Math.min(lane, MAX_DRAWN_LANES) * laneWidth;
}

/** Left edge of the text beside `lanes` lanes. */
export function contentLeftFor(lanes: number, laneWidth: number): number {
  return Math.max(MIN_CONTENT_LEFT, laneCenterX(Math.max(0, lanes - 1), laneWidth) + AFTER_LANES);
}

export function laneColor(color: number): string {
  return `var(--rg-lane-${color})`;
}

/** Stops of the pixel atlas, from the water to the stars. Lane 0, the current branch, has the first one to itself. */
export const ATLAS_STOPS = 12;

export function atlasStop(lane: number): number {
  return lane < ATLAS_STOPS ? lane : 1 + ((lane - ATLAS_STOPS) % (ATLAS_STOPS - 1));
}

export function atlasColor(lane: number): string {
  return `var(--rg-orbit-${atlasStop(lane)})`;
}

/** Colours of the names on a line: of the frame, and of a filled label with its letters. */
export interface BranchInk {
  line: string;
  fill: string;
  text: string;
}

const LINE_INKS: readonly BranchInk[] = Array.from({ length: LANE_COLORS }, (_, color) => ({ line: laneColor(color), fill: `var(--rg-ref-${color})`, text: `var(--rg-ref-ink-${color})` }));
const ATLAS_INKS: readonly BranchInk[] = Array.from({ length: ATLAS_STOPS }, (_, stop) => ({ line: atlasColor(stop), fill: atlasColor(stop), text: "var(--rg-orbit-ink)" }));

export function branchInk(row: GraphRow | undefined, atlas: boolean): BranchInk {
  return (atlas ? ATLAS_INKS[atlasStop(row?.lane ?? 0)] : LINE_INKS[row?.color ?? 0]) as BranchInk;
}

/** A line that goes over to another lane, on its way of one row. */
export interface Bend extends LaneLine {
  d: string;
  /** Lane of the branch that it belongs to: where a first parent leads away it is still this one. */
  branch: number;
}

export interface RowLines {
  /** Straight pieces: lane, colour, and from where to where in the row. */
  straight: ReadonlyArray<LaneLine & { from: number; to: number }>;
  bends: readonly Bend[];
}

/** From one place to another, leaving and arriving straight up and down. */
function bend(x1: number, y1: number, x2: number, y2: number): string {
  const middle: number = (y1 + y2) / 2;
  return `M${x1} ${y1}C${x1} ${middle} ${x2} ${middle} ${x2} ${y2}`;
}

/** Room that a mark of the atlas takes on its line, from its middle. */
const ATLAS_MARK = 8;
/** How far the level piece of a step is from the edge of a row: the row below is painted over this one, and must not cut it. */
const STEP_INSET = 3;

/** The same with straight pieces and cut corners. `level` is where it goes across. */
function step(x1: number, y1: number, x2: number, y2: number, level: number): string {
  const corner: number = Math.min(Math.abs(x2 - x1) / 2, ATLAS_MARK);
  const way: number = Math.sign(x2 - x1) * corner;
  return `M${x1} ${y1}V${level - corner}L${x1 + way} ${level}H${x2 - way}L${x2} ${level + corner}V${y2}`;
}

/** Lanes that this row opens: a line bends into them, and they have nothing above it. */
const opened = (row: GraphRow | undefined): ReadonlySet<number> => {
  if (row === undefined) return new Set();
  const passing: ReadonlySet<number> = new Set(row.passing.map((line) => line.lane));
  return new Set(row.outgoing.map((line) => line.lane).filter((lane) => lane !== row.lane && !passing.has(lane)));
};
/** Lanes that end at the commit of this row, coming from another one. */
const closed = (row: GraphRow | undefined): ReadonlySet<number> => new Set((row?.incoming ?? []).map((line) => line.lane).filter((lane) => lane !== row?.lane));

/**
 * What a row draws. A line that changes its lane takes the whole way from the
 * middle of one row to the middle of the next, so a row has to know its
 * neighbours: where a bend comes in, the straight piece is left out.
 * `stepped` draws it in the straight pieces of the atlas.
 */
export function linesOf(row: GraphRow, above: GraphRow | undefined, below: GraphRow | undefined, height: number, laneWidth: number, stepped: boolean = false): RowLines {
  const middle: number = height / 2;
  const sizes: LineSizes = lineSizes(height, laneWidth);
  // This row is painted over the one above: clear the largest inner hole (head light / open hole) while staying inside the ring.
  const belowHole: number = stepped ? ATLAS_MARK : (sizes.light + sizes.ring) / 2;
  const x = (lane: number): number => laneCenterX(lane, laneWidth);
  const comesIn: ReadonlySet<number> = opened(above);
  const goesOut: ReadonlySet<number> = closed(below);
  const straight: Array<LaneLine & { from: number; to: number }> = [];
  const add = (line: LaneLine, from: number, to: number): void => {
    if (from < to) straight.push({ ...line, from, to });
  };
  const top = (lane: number): number => (comesIn.has(lane) ? middle : 0);
  const end = (lane: number): number => (goesOut.has(lane) ? middle : height);
  for (const line of row.passing) add(line, top(line.lane), end(line.lane));
  const bends: Bend[] = [];
  for (const line of row.incoming) {
    if (line.lane === row.lane) add(line, top(line.lane), middle);
    else {
      const from: number = (above?.lane === line.lane ? belowHole : 0) - middle;
      bends.push({ ...line, branch: line.lane, d: stepped ? step(x(line.lane), from, x(row.lane), middle, STEP_INSET) : bend(x(line.lane), from, x(row.lane), middle) });
    }
  }
  row.outgoing.forEach((line, parent) => {
    if (line.lane === row.lane) add(line, middle, end(line.lane));
    else {
      const d: string = stepped ? step(x(row.lane), middle, x(line.lane), middle + height, height - STEP_INSET) : bend(x(row.lane), middle, x(line.lane), middle + height);
      bends.push({ ...line, branch: parent === 0 ? row.lane : line.lane, d });
    }
  });
  return { straight, bends };
}
