import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { GraphCell, NextCommit } from "./GraphCell";
import { initialLayoutState, layoutCommits, type GraphCommit, type GraphRow } from "./graphLayout";
import { contentLeftFor, laneCenterX, laneWidthFor, lineSizes, linesOf, MAX_DRAWN_LANES } from "./lines";

const ROW = 34;
const LANE = 20;
const commit = (oid: string, ...parents: string[]): GraphCommit => ({ oid, parents });

/** Pieces of all lines of a history, in the coordinates of the whole picture. */
function draw(commits: readonly GraphCommit[], head: string) {
  const rows: GraphRow[] = layoutCommits(commits, initialLayoutState(head)).rows;
  const pieces = rows.flatMap((row, index) => {
    const { straight, bends } = linesOf(row, rows[index - 1], rows[index + 1], ROW, LANE);
    const top: number = index * ROW;
    return [
      ...straight.map(({ lane, from, to }) => ({ from: [laneCenterX(lane, LANE), top + from], to: [laneCenterX(lane, LANE), top + to] })),
      ...bends.map(({ d }) => {
        const numbers: number[] = (d.match(/-?[\d.]+/g) ?? []).map(Number);
        return { from: [numbers[0], (numbers[1] as number) + top], to: [numbers[6], (numbers[7] as number) + top] };
      }),
    ];
  });
  return { rows, pieces };
}

describe("lines of the history", () => {
  it("have no loose ends: every piece starts and ends at a ring or on another line", () => {
    const { rows, pieces } = draw(
      [commit("tip", "b1"), commit("head", "m"), commit("m", "a2", "b1"), commit("b2", "b1"), commit("b1", "a1"), commit("a2", "a1"), commit("x", "a1"), commit("a1", "a0"), commit("a0")],
      "head",
    );
    // A line may start anywhere on the ring outside its inner hole (including head/open rings).
    const ringRadius: number = lineSizes(ROW, LANE).ring;
    const atRing = (x: unknown, y: unknown): boolean => rows.some((row, index) => laneCenterX(row.lane, LANE) === x && Math.abs((y as number) - index * ROW - ROW / 2) < ringRadius);
    const loose = pieces.flatMap((piece) => {
      const others = pieces.filter((other) => other !== piece);
      return [piece.from, piece.to].filter(([x, y]) => {
        if (atRing(x, y)) return false;
        const meets = (end: readonly unknown[]): boolean => end[0] === x && end[1] === y;
        const passes = ({ from, to }: (typeof pieces)[number]): boolean => from[0] === x && to[0] === x && (from[1] as number) <= (y as number) && (y as number) <= (to[1] as number);
        return !others.some((other) => meets(other.from) || meets(other.to) || passes(other));
      });
    });
    expect(loose).toEqual([]);
  });

  it("change their lane on the way of a whole row, and draw nothing straight beside that", () => {
    const { rows } = draw([commit("head", "m"), commit("m", "a", "b"), commit("b", "a"), commit("a")], "head");
    const [, merge, side, base] = rows as [GraphRow, GraphRow, GraphRow, GraphRow];
    expect(linesOf(merge, rows[0], side, ROW, LANE).bends).toHaveLength(1);
    // The commit on the side: its line comes in and goes out as a bend.
    const lane: number = side.lane;
    expect(linesOf(side, merge, base, ROW, LANE).straight.filter((line) => line.lane === lane)).toEqual([]);
  });

  it("move closer when there are many and stop growing", () => {
    expect([1, 4, 5, 8, 9, 40].map(laneWidthFor)).toEqual([20, 20, 16, 16, 12, 12]);
    expect(laneCenterX(MAX_DRAWN_LANES + 5, 12)).toBe(laneCenterX(MAX_DRAWN_LANES, 12));
    expect(contentLeftFor(1, 20)).toBe(contentLeftFor(3, 20));
    expect(contentLeftFor(12, 12)).toBeGreaterThan(contentLeftFor(3, 20));
  });
});

describe("GraphCell", () => {
  const row = (more: Partial<GraphRow> = {}): GraphRow => ({ oid: "a", lane: 0, color: 0, merge: false, root: false, incoming: [{ lane: 0, color: 0 }], outgoing: [{ lane: 0, color: 0 }], passing: [], width: 1, ...more });
  const cell = (of: GraphRow, { head = false, open = false, next }: { head?: boolean; open?: boolean; next?: "full" | "top" } = {}) =>
    render(<GraphCell row={of} above={undefined} below={undefined} width={104} height={ROW} laneWidth={LANE} head={head} open={open} next={next} top={ROW} />).container;
  const mark = (container: HTMLElement) => container.querySelector("[data-mark]") as SVGGElement;
  const radii = (container: HTMLElement): number[] => [...mark(container).querySelectorAll("circle")].map((circle) => Number(circle.getAttribute("r")));

  it("shows what a commit is by its ring, not only by its colour", () => {
    const [plain, merge, root, head, open] = [cell(row()), cell(row({ merge: true })), cell(row({ root: true, outgoing: [] })), cell(row(), { head: true }), cell(row(), { open: true })];
    expect([plain, merge, root, head].map((container) => mark(container).getAttribute("data-mark"))).toEqual(["commit", "merge", "root", "head"]);
    expect(radii(merge)[1]).toBeGreaterThan(radii(plain)[1] as number);
    expect(radii(root)).toHaveLength(1);
    expect(radii(head)[0]).toBeGreaterThan(radii(open)[0] as number);
    expect(mark(head).querySelectorAll("circle")[1]?.getAttribute("fill")).toBe("var(--rg-accent)");
  });

  it("has a line from an open commit to its page, in the colour of its branch", () => {
    const line = cell(row({ lane: 1, color: 3 }), { open: true }).querySelector("[data-open]");
    expect([line?.getAttribute("d"), line?.getAttribute("stroke")]).toEqual([`M${laneCenterX(1, LANE)} 17H104`, "var(--rg-lane-3)"]);
    expect(line?.classList.contains("rg-line-grow")).toBe(true);
    expect(cell(row()).querySelector("[data-open]")).toBeNull();
  });

  it("keeps incoming bends outside head and open center holes and handles clamped lanes", () => {
    const sizes = lineSizes(ROW, LANE);
    const { rows } = draw([commit("head", "a", "b"), commit("b", "a"), commit("a")], "head");
    const headRow = rows[0] as GraphRow;
    const childRow = rows[1] as GraphRow;
    const { bends } = linesOf(childRow, headRow, rows[2], ROW, LANE);
    const numbers: number[] = (bends[0]?.d.match(/-?[\d.]+/g) ?? []).map(Number);
    const startY: number = (numbers[1] as number) + ROW / 2;
    expect(startY).toBeGreaterThan(sizes.light);
    expect(startY).toBeGreaterThan(sizes.openHole);

    const clamped = row({
      lane: MAX_DRAWN_LANES + 2,
      incoming: [
        { lane: MAX_DRAWN_LANES, color: 1 },
        { lane: MAX_DRAWN_LANES + 1, color: 2 },
      ],
      outgoing: [],
    });
    const rendered = cell(clamped);
    expect(rendered.querySelectorAll("path")).toHaveLength(2);
  });

  it("goes on with the dashes where the row above ended", () => {
    const dashes = cell(row(), { next: "full" }).querySelector("[data-next]");
    expect([dashes?.getAttribute("d"), dashes?.getAttribute("stroke-dashoffset")]).toEqual(["M34 0V34", "2"]);
    expect(cell(row(), { next: "top" }).querySelector("[data-next]")?.getAttribute("d")).toBe("M34 0V17");
  });

  it("draws the next commit as an empty ring that is not tied to anything in a new repository", () => {
    const next = (linked: boolean) => render(<NextCommit width={104} height={52} laneWidth={LANE} linked={linked} open={false} />).container;
    expect(next(true).querySelector("[data-next]")).not.toBeNull();
    expect(next(false).querySelector("[data-next]")).toBeNull();
    expect(next(false).querySelector("circle")?.getAttribute("fill")).toBe("var(--rg-surface)");
  });
});
