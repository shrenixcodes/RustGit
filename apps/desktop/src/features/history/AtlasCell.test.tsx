import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { AtlasCell } from "./AtlasCell";
import { initialLayoutState, layoutCommits, type GraphRow } from "./graphLayout";
import { ATLAS_STOPS, atlasStop, branchInk, laneCenterX, linesOf } from "./lines";

const ROW = 34;
const LANE = 20;
/** A side branch that is merged, next to the line of the current branch. */
const [merge, side, base] = layoutCommits(
  [
    { oid: "m", parents: ["a", "b"] },
    { oid: "b", parents: ["a"] },
    { oid: "a", parents: [] },
  ],
  initialLayoutState("m"),
).rows as [GraphRow, GraphRow, GraphRow];

const cell = (row: GraphRow, more: { head?: boolean; open?: boolean; tip?: boolean; laneWidth?: number } = {}) =>
  render(<AtlasCell row={row} above={undefined} below={undefined} width={104} height={ROW} laneWidth={more.laneWidth ?? LANE} head={more.head ?? false} open={more.open ?? false} next={undefined} top={ROW} tip={more.tip ?? false} />).container;
const kind = (container: HTMLElement): string | null | undefined => container.querySelector("[data-mark]")?.getAttribute("data-mark");

describe("pixel atlas", () => {
  it("tells commits, branches, merges, the first commit and the one that is checked out apart without colour", () => {
    expect([cell(side), cell(side, { tip: true }), cell(base)].map(kind)).toEqual(["commit", "station", "root"]);
    // A branch at the first commit is still a branch.
    expect(kind(cell(base, { tip: true }))).toBe("station");
    const sign = (container: HTMLElement) => container.querySelector("[data-sign]")?.getAttribute("data-sign");
    expect([cell(side), cell(merge), cell(merge, { head: true })].map(sign)).toEqual([undefined, "merge", "head"]);
    expect(cell(side, { open: true }).querySelector("[data-open]")?.getAttribute("d")).toBe(`M${laneCenterX(side.lane, LANE)} 17H104`);
  });

  it("takes the picture of the lane, and a smaller one where lanes stand close", () => {
    const position = (container: HTMLElement) => container.querySelector<HTMLElement>("[data-mark]")?.style.backgroundPosition;
    expect(position(cell(side, { tip: true }))).toBe("-24px 0px");
    expect(position(cell(side))).toBe("-24px -24px");
    expect(position(cell(side, { tip: true, laneWidth: 12 }))).toBe("-24px -48px");
  });

  it("keeps the first stop for the current branch, however many lanes there are", () => {
    const stops: number[] = Array.from({ length: 60 }, (_, lane) => atlasStop(lane));
    expect(stops.filter((stop) => stop === 0)).toHaveLength(1);
    expect(Math.max(...stops)).toBe(ATLAS_STOPS - 1);
    expect(stops.some((stop, lane) => lane > 0 && stop === stops[lane - 1])).toBe(false);
  });

  it("gives a name the colour of its line", () => {
    expect(branchInk(side, true).fill).toBe("var(--rg-orbit-1)");
    expect(branchInk(side, false).fill).toBe(`var(--rg-ref-${side.color})`);
  });

  it("steps to the other lane inside one row, so that the next row does not cut the line", () => {
    const [out] = linesOf(merge, undefined, side, ROW, LANE, true).bends;
    // From the middle of this row to the middle of the next, and across above the border between them.
    expect([out?.d, out?.branch]).toEqual(["M34 17V23L42 31H46L54 39V51", side.lane]);
    const [home] = linesOf(side, merge, base, ROW, LANE, true).bends;
    expect([home?.d, home?.branch]).toEqual(["M54 17V23L46 31H42L34 39V51", side.lane]);
    // A lane that ends here comes in from below the mark above, and goes across below the border.
    const rows = layoutCommits(
      [
        { oid: "x", parents: ["a"] },
        { oid: "m", parents: ["a"] },
        { oid: "a", parents: [] },
      ],
      initialLayoutState("m"),
    ).rows as [GraphRow, GraphRow, GraphRow];
    expect(linesOf(rows[2], rows[1], undefined, ROW, LANE, true).bends.map(({ d }) => d)).toEqual(["M54 -17V-5L46 3H42L34 11V17"]);
  });
});
