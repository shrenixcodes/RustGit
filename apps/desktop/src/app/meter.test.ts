import { describe, expect, it } from "vitest";
import type { LogCommit, LogPage } from "../services/types";
import { blend, boundsOf, colourPeople, commitsIn, dayOf, daysAt, describeDay, describeMeter, furthest, levelOf, readMeter, rowOf, weekOf } from "./meter";

/** A Wednesday. */
const NOW: Date = new Date(2026, 11, 30, 15, 30);
const noon = (days: number): number => new Date(2026, 11, 30 - days, 12).getTime() / 1000;
/** A commit some days ago, at noon. */
const commit = (days: number, authorName = "Ada", authorEmail = "ada@x"): LogCommit => ({ oid: `${days}`, parents: [], summary: "", authorName, authorEmail, authorTime: noon(days), committerTime: noon(days) });
const page = (days: readonly number[], hasMore = false): LogPage => ({ commits: days.map((day) => commit(day)), hasMore });
const of = (...commits: LogCommit[]) => readMeter([{ commits, hasMore: false }], NOW);

describe("the meter", () => {
  it("has a square for every day, a week in every column", () => {
    const meter = readMeter([page([0])], NOW);
    expect(daysAt(meter, 29, 3, 0)).toBe(0);
    // Sunday is at the top, and Thursday is still to come.
    expect(daysAt(meter, 29, 0, 0)).toBe(3);
    expect(daysAt(meter, 29, 4, 0)).toBe(-1);
    expect(dayOf(meter, -1)).toBeNull();
    expect(daysAt(meter, 28, 3, 0)).toBe(7);
    expect(daysAt(meter, 29, 3, 2)).toBe(14);
    for (const days of [0, 3, 4, 10, 11, 200]) expect(daysAt(meter, 29, rowOf(meter, days), weekOf(meter, days))).toBe(days);
  });

  it("counts the commits of every day", () => {
    const meter = readMeter([page([0, 0, 0, 1, 3, 206, 207])], NOW);
    expect(dayOf(meter, 0)?.commits).toBe(3);
    expect(dayOf(meter, 2)).toEqual({ commits: 0, people: [], oid: null });
    // The first Sunday that is shown is 206 days ago.
    expect(commitsIn(meter)).toBe(6);
    expect(commitsIn(meter, 1)).toBe(2);
    expect(describeMeter(meter)).toBe("commits, last 30 weeks");
    expect(commitsIn(readMeter([], NOW))).toBe(0);
  });

  it("goes by the date that the history shows", () => {
    const meter = of({ ...commit(0), authorTime: noon(5) });
    expect(dayOf(meter, 5)?.commits).toBe(1);
    expect(dayOf(meter, 0)?.commits).toBe(0);
  });

  it("does not take a day for complete of which more commits may follow", () => {
    const meter = readMeter([page([0, 1, 2, 3, 4, 4], true)], NOW);
    expect(meter).toMatchObject({ known: 4, whole: false });
    expect(dayOf(meter, 4)).toBeNull();
    expect(describeMeter(meter)).toBe("commits, last 4 days");
    expect(describeMeter(readMeter([page([0, 0], true)], NOW))).toBe("commits today");
    expect(describeMeter(readMeter([page([0, 30], true)], NOW))).toBe("commits, last 4 weeks");
  });

  it("goes back to the first commit, and into what is not read yet", () => {
    const meter = readMeter([page([0, 230])], NOW);
    const back = furthest(meter, false);
    expect(weekOf(meter, 230)).toBe(back + 29);
    expect(commitsIn(meter, back)).toBe(1);
    expect(describeMeter(meter, back)).toMatch(/2026/);
    expect(furthest(readMeter([page([0])], NOW), false)).toBe(0);
    expect(furthest(readMeter([page([0, 0], true)], NOW), true)).toBeGreaterThan(0);
  });

  it("is not thrown off by a clock that is ahead, or a date that is none", () => {
    expect(dayOf(readMeter([page([-2, 0])], NOW), 0)?.commits).toBe(2);
    expect(commitsIn(of({ ...commit(0), authorTime: 1e15 }, commit(1)))).toBe(1);
  });

  it("knows who committed on a day, also under other names and addresses", () => {
    const meter = of(commit(1, "Bo", "b@x"), commit(1, "Ada", "a@x"), commit(1, "Ada L", "A@x"), commit(1, "ada", "home@x"));
    expect(dayOf(meter, 1)?.people.map(({ person, commits }) => [person.name, commits])).toEqual([["Ada", 3], ["Bo", 1]]);
    expect(dayOf(meter, 1)?.oid).toBe("1");
  });

  it("gives everybody a colour that they keep", () => {
    const first = of(commit(1, "Ada", "a@x"), commit(1, "Ada", "a@x"), commit(2, "Bo", "b@x"));
    expect([...colourPeople(7, first)].map(([{ name }, colour]) => [name, colour])).toEqual([["Ada", 0], ["Bo", 1]]);
    // Bo has more now, and there is somebody new.
    const later = of(commit(0, "Cy", "c@x"), commit(0, "Bo", "b@x"), commit(0, "Bo", "b@x"), commit(0, "Bo", "b@x"), commit(1, "Ada", "a@x"));
    expect(Object.fromEntries([...colourPeople(7, later)].map(([{ name }, colour]) => [name, colour]))).toEqual({ Ada: 0, Bo: 1, Cy: 2 });
  });

  it("mixes the colours of two who share a day, always to the same one, and shows more people as white", () => {
    const ada = (days: number) => commit(days, "Ada", "a@x");
    const bo = (days: number) => commit(days, "Bo", "b@x");
    const meter = of(ada(1), bo(1), ada(2), ...Array.from({ length: 99 }, () => ada(3)), bo(3), ada(4), bo(4), bo(4), ada(5), bo(5), commit(5, "Cy", "c@x"));
    const colours = colourPeople(8, meter);
    const colourOf = (days: number): string => blend(dayOf(meter, days)?.people ?? [], colours);
    expect(colourOf(2)).toBe("var(--rg-screen-person-0)");
    expect([1, 3, 4].map(colourOf)).toEqual(new Array(3).fill("color-mix(in oklch, var(--rg-screen-person-0), var(--rg-screen-person-1))"));
    expect(colourOf(5)).toBe("var(--rg-screen-strong)");
  });

  it("is brighter the more there is, and never too full", () => {
    expect([1, 3, 6, 12, 5_000].map(levelOf)).toEqual([1, 2, 3, 4, 4]);
  });

  it("says when a day is, and where it begins and ends", () => {
    const meter = readMeter([], NOW);
    expect(describeDay(meter, 1)).toMatch(/Tue.*29/);
    expect(boundsOf(meter, 1)).toEqual({ start: noon(1) - 12 * 3600, end: noon(0) - 12 * 3600 });
    expect(boundsOf(meter, 0).end).toBe(Infinity);
  });
});
