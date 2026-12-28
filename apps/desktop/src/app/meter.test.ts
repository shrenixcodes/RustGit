import { describe, expect, it } from "vitest";
import type { LogCommit, LogPage } from "../services/types";
import { COLUMNS, describeMeter, readMeter } from "./meter";

const NOW: Date = new Date(2026, 11, 27, 15, 30);
/** A commit some days ago, at noon. */
const commit = (days: number): LogCommit => ({ oid: "a", parents: [], summary: "", authorName: "", authorEmail: "", authorTime: 0, committerTime: new Date(2026, 11, 27 - days, 12).getTime() / 1000 });
const page = (days: readonly number[], hasMore = false): LogPage => ({ commits: days.map(commit), hasMore });

describe("the meter", () => {
  it("counts the commits of every day, today at the right", () => {
    const meter = readMeter([page([0, 0, 0, 1, 3, 3, 29, 30])], NOW);
    expect(meter).toMatchObject({ unit: "day", known: COLUMNS, commits: 7 });
    expect([meter.bars.at(-1), meter.bars.at(-2), meter.bars.at(-3), meter.bars.at(-4), meter.bars[0]]).toEqual([3, 1, 0, 2, 1]);
    expect(describeMeter(meter)).toBe("commits, last 30 days");
  });

  it("stays in the frame on busy days, and shows a single commit beside them", () => {
    const meter = readMeter([page([...new Array<number>(80).fill(0), 1, 2, 3, ...new Array<number>(40).fill(4)])], NOW);
    expect(meter.bars.slice(-5)).toEqual([4, 1, 1, 1, 8]);
  });

  it("does not take a day for complete of which more commits may follow", () => {
    const meter = readMeter([page([0, 1, 2, 3, 4, 4], true)], NOW);
    expect(meter).toMatchObject({ known: 4, commits: 4 });
    expect(meter.bars.at(-5)).toBe(0);
    expect(describeMeter(meter)).toBe("commits, last 4 days");
    expect(describeMeter(readMeter([page(new Array<number>(300).fill(0), true)], NOW))).toBe("commits today");
  });

  it("looks further back where little has happened lately", () => {
    const weeks = readMeter([page([1, 2, 9, 30, 45])], NOW);
    expect(weeks).toMatchObject({ unit: "week", commits: 5 });
    expect(weeks.bars.slice(-7)).toEqual([1, 0, 1, 0, 0, 1, 2]);
    expect(describeMeter(readMeter([page([200, 260, 320, 400])], NOW))).toBe("commits, last 30 months");
    // One commit is a picture as well, and none is a dark meter.
    expect(readMeter([page([2])], NOW)).toMatchObject({ unit: "day", commits: 1 });
    expect(readMeter([], NOW)).toMatchObject({ unit: "day", commits: 0, known: COLUMNS });
  });

  it("is not thrown off by a clock that is ahead", () => {
    expect(readMeter([page([-2, 0, 1, 2, 3])], NOW).bars.at(-1)).toBe(2);
  });
});
