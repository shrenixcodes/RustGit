import { describe, expect, it } from "vitest";
import type { LogCommit, LogPage } from "../services/types";
import { barsOf, commitsIn, describeColumn, describeMeter, furthest, readMeter, spanAt } from "./meter";

const NOW: Date = new Date(2026, 11, 27, 15, 30);
/** A commit some days ago, at noon. */
const commit = (days: number): LogCommit => ({ oid: "a", parents: [], summary: "", authorName: "", authorEmail: "", authorTime: 0, committerTime: new Date(2026, 11, 27 - days, 12).getTime() / 1000 });
const page = (days: readonly number[], hasMore = false): LogPage => ({ commits: days.map(commit), hasMore });

describe("the meter", () => {
  it("counts the commits of every day, today at the right", () => {
    const meter = readMeter([page([0, 0, 0, 1, 3, 3, 29, 30])], NOW);
    expect(meter).toMatchObject({ unit: "day", known: 31, whole: true });
    expect(commitsIn(meter)).toBe(7);
    const bars = barsOf(meter);
    expect([bars.at(-1), bars.at(-2), bars.at(-3), bars.at(-4), bars[0]]).toEqual([3, 1, 0, 2, 1]);
    expect(describeMeter(meter)).toBe("commits, last 30 days");
  });

  it("stays in the frame on busy days, and shows a single commit beside them", () => {
    const meter = readMeter([page([...new Array<number>(80).fill(0), 1, 2, 3, ...new Array<number>(40).fill(4)])], NOW);
    expect(barsOf(meter).slice(-5)).toEqual([4, 1, 1, 1, 8]);
  });

  it("does not take a day for complete of which more commits may follow", () => {
    const meter = readMeter([page([0, 1, 2, 3, 4, 4], true)], NOW);
    expect(meter).toMatchObject({ known: 4, whole: false });
    expect(commitsIn(meter)).toBe(4);
    expect(barsOf(meter).at(-5)).toBe(0);
    expect(spanAt(meter, 4)).toBeNull();
    expect(describeMeter(meter)).toBe("commits, last 4 days");
    expect(describeMeter(readMeter([page(new Array<number>(300).fill(0), true)], NOW))).toBe("commits today");
  });

  it("looks further back where little has happened lately", () => {
    const weeks = readMeter([page([1, 2, 9, 30, 45])], NOW);
    expect(weeks.unit).toBe("week");
    expect(commitsIn(weeks)).toBe(5);
    expect(barsOf(weeks).slice(-7)).toEqual([1, 0, 1, 0, 0, 1, 2]);
    expect(describeMeter(readMeter([page([200, 260, 320, 400])], NOW))).toBe("commits, last 30 months");
    // One commit is a picture as well, and none is a dark meter.
    expect(readMeter([page([2])], NOW).unit).toBe("day");
    expect(commitsIn(readMeter([], NOW))).toBe(0);
  });

  it("is not thrown off by a clock that is ahead, or a date that is none", () => {
    expect(barsOf(readMeter([page([-2, 0, 1, 2, 3])], NOW)).at(-1)).toBe(2);
    const odd: LogPage = { commits: [{ ...commit(0), committerTime: 1e15 }, commit(1)], hasMore: false };
    expect(commitsIn(readMeter([odd], NOW))).toBe(1);
  });

  it("goes back to the first commit, and into what is not read yet", () => {
    const days: number[] = [0, 1, 2, 3, 40];
    const meter = readMeter([page(days)], NOW);
    expect(furthest(meter, false)).toBe(11);
    expect(barsOf(meter, 11)[0]).toBe(1);
    expect(commitsIn(meter, 11)).toBe(1);
    expect(describeMeter(meter, 11, NOW)).toMatch(/17.*Nov|Nov.*17/);
    expect(furthest(readMeter([page([0, 1, 2, 3, 3], true)], NOW), true)).toBe(3);
  });

  it("knows who committed on a day, each once", () => {
    const by = (name: string, email: string): LogCommit => ({ ...commit(1), authorName: name, authorEmail: email });
    const meter = readMeter([{ commits: [by("Ada", "a@x"), by("Bo", "b@x"), by("Ada L", "A@x")], hasMore: false }], NOW);
    expect(spanAt(meter, 1)).toEqual({ commits: 3, people: [{ name: "Ada", email: "a@x" }, { name: "Bo", email: "b@x" }] });
    expect(spanAt(meter, 5)).toEqual({ commits: 0, people: [] });
  });

  it("says when a bar is", () => {
    expect(describeColumn("day", 1, NOW)).toMatch(/Sat.*26/);
    expect(describeColumn("week", 0, NOW)).toMatch(/21.*27/);
    expect(describeColumn("month", 12, NOW)).toBe("December 2025");
  });
});
