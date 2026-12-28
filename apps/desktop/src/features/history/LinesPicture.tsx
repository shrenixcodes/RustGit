import { Ring } from "./GraphCell";
import { initialLayoutState, layoutCommits, type GraphRow } from "./graphLayout";
import { laneCenterX, laneColor, lineSizes, linesOf, type LineSizes } from "./lines";

const ROW = 34;
const LANE = 20;
/** What is shown of it at least: all lanes, and the first rows. */
const [LEFT, WIDTH, HEIGHT] = [-20, 170, 7 * ROW];
const SIZES: LineSizes = lineSizes(ROW, LANE);

/** A history that nobody made, as `commit: parents`, with branches that come and go like in a real one. */
const SAMPLE: readonly string[] = [
  "head: a1", "t2: t1", "a1: a2 m2", "u2: u1", "t1: a2", "m2: m1", "w3: w2", "a2: a3", "u1: a4", "m1: a3", "a3: a4", "w2: w1", "a4: a5 v2",
  "a5: a6", "v2: v1", "w1: a7", "a6: a7", "v1: a8", "a7: a8", "x2: x1", "a8: a9", "x1: a10", "a9: a10", "a10:",
];

interface Line {
  lane: number;
  color: number;
  from: number;
  to: number;
}

interface Drawing {
  /** The commits, and how far down each one is: the place of the next commit is the first row. */
  commits: Array<{ row: GraphRow; top: number }>;
  bends: Array<{ d: string; color: number; top: number }>;
  straight: Line[];
}

function draw(): Drawing {
  const graph = SAMPLE.map((line) => {
    const [oid = "", parents = ""] = line.split(":");
    return { oid, parents: parents.split(" ").filter((parent) => parent !== "") };
  });
  const { rows } = layoutCommits(graph, initialLayoutState("head"));
  const drawing: Drawing = { commits: [], bends: [], straight: [] };
  rows.forEach((row, index) => {
    const top: number = (index + 1) * ROW;
    const lines = linesOf(row, rows[index - 1], rows[index + 1], ROW, LANE);
    drawing.commits.push({ row, top });
    drawing.bends.push(...lines.bends.map(({ d, color }) => ({ d, color, top })));
    // The pieces of all rows are one line: enlarged, one would see where they meet.
    for (const { lane, color, from, to } of lines.straight) {
      const before: Line | undefined = drawing.straight.find((line) => line.lane === lane && line.color === color && line.to === top + from);
      if (before !== undefined) before.to = top + to;
      else drawing.straight.push({ lane, color, from: top + from, to: top + to });
    }
  });
  return drawing;
}
const { commits, bends, straight }: Drawing = draw();

/** The lines of a history, large, on the page that has none to show yet. Decoration. */
export function LinesPicture({ className = "" }: { className?: string }) {
  const x = (lane: number): number => laneCenterX(lane, LANE);
  return (
    <svg aria-hidden viewBox={`${LEFT} 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="xMidYMin slice" fill="none" strokeWidth={SIZES.line} className={className}>
      <path d={`M${x(0)} ${ROW / 2}V${1.5 * ROW}`} stroke="var(--rg-next)" strokeDasharray={`${SIZES.line} ${SIZES.line}`} strokeDashoffset={SIZES.line / 2} />
      {bends.map(({ d, color, top }) => (
        <path key={`${top} ${d}`} d={d} transform={`translate(0 ${top})`} stroke={laneColor(color)} />
      ))}
      {straight.map(({ lane, color, from, to }) => (
        // A little longer than it is, so that there is no gap to a bend.
        <path key={`${lane} ${from}`} d={`M${x(lane)} ${from - 0.3}V${to + 0.3}`} stroke={laneColor(color)} />
      ))}
      <circle cx={x(0)} cy={ROW / 2} r={6.5} stroke="var(--rg-next)" strokeWidth={3} fill="var(--rg-surface)" />
      {commits.map(({ row, top }, index) => (
        <Ring key={row.oid} x={x(row.lane)} y={top + ROW / 2} row={row} head={index === 0} open={false} sizes={SIZES} />
      ))}
    </svg>
  );
}
