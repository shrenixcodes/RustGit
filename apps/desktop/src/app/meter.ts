import { formatDays, formatMonth, formatWeekday } from "../features/history/time";
import type { LogPage } from "../services/types";

/** How many bars the meter shows at a time, and how many squares a bar has. */
export const COLUMNS = 30;
export const ROWS = 8;

export type MeterUnit = "day" | "week" | "month";

export interface Person {
  name: string;
  email: string;
}

/** What was committed on one day, in one week or in one month. */
export interface Span {
  commits: number;
  /** Who wrote them, the most recent one first. */
  people: readonly Person[];
}

export interface Meter {
  unit: MeterUnit;
  /** By how many days, weeks or months ago; those without commits are not in it. */
  spans: ReadonlyMap<number, Span>;
  /** How many of them, from the present one back, are complete: the history is read page by page. */
  known: number;
  /** Whether the history begins within the known ones. */
  whole: boolean;
}

/** As many bars with something in them make a picture; with fewer the meter counts in longer spans. */
const ENOUGH = 4;
/** No more commits than this are counted, however much of the history is loaded. */
export const COUNTED = 20_000;
const DAY = 86_400_000;
const NOTHING: Span = { commits: 0, people: [] };

const midnight = (date: Date): number => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** Bars between the commit and now: 0 for today, this week or this month. */
function ago(seconds: number, unit: MeterUnit, now: Date): number {
  const date: Date = new Date(seconds * 1000);
  if (unit === "month") return (now.getFullYear() - date.getFullYear()) * 12 + now.getMonth() - date.getMonth();
  // A day with a change of the clocks is an hour shorter or longer.
  const days: number = Math.round((midnight(now) - midnight(date)) / DAY);
  return unit === "day" ? days : Math.floor(days / 7);
}

function measure(pages: readonly LogPage[], unit: MeterUnit, now: Date): Meter {
  const spans: Map<number, { commits: number; people: Map<string, Person> }> = new Map();
  let counted = 0;
  let last: number | null = null;
  let oldest = 0;
  for (const page of pages) {
    for (const commit of page.commits) {
      if (++counted > COUNTED) break;
      // A clock that is ahead writes commits of tomorrow.
      const column: number = Math.max(0, ago(commit.committerTime, unit, now));
      // Git stores any number as a date, also those that are none.
      if (Number.isNaN(column)) continue;
      last = column;
      oldest = Math.max(oldest, column);
      let span = spans.get(column);
      if (span === undefined) spans.set(column, (span = { commits: 0, people: new Map() }));
      span.commits += 1;
      const key: string = commit.authorEmail.toLowerCase();
      if (!span.people.has(key)) span.people.set(key, { name: commit.authorName, email: commit.authorEmail });
    }
  }
  const more: boolean = pages.at(-1)?.hasMore === true || counted > COUNTED;
  // The day of the last commit that is loaded may have more of them.
  const known: number = more && last !== null ? Math.max(1, last) : oldest + 1;
  return {
    unit,
    known,
    whole: !more,
    spans: new Map([...spans].filter(([column]) => column < known).map(([column, { commits, people }]) => [column, { commits, people: [...people.values()] }])),
  };
}

/** The span that many bars ago; null where the history has not been read. */
export function spanAt(meter: Meter, column: number): Span | null {
  return meter.spans.get(column) ?? (meter.whole || column < meter.known ? NOTHING : null);
}

/** Lit squares per bar, the oldest first; the last one is `back` bars ago. */
export function barsOf(meter: Meter, back = 0): number[] {
  const counts: number[] = Array.from({ length: COLUMNS }, (_, slot) => meter.spans.get(columnAt(slot, back))?.commits ?? 0);
  const most: number = Math.max(ROWS, ...counts);
  return counts.map((count) => (count === 0 ? 0 : Math.max(1, Math.round((count / most) * ROWS))));
}

/** How long ago the bar in that place is, counted from the left. */
export const columnAt = (slot: number, back: number): number => back + COLUMNS - 1 - slot;

/** How far back the meter goes. While there is `more` to read it goes on into what is not known yet. */
export const furthest = (meter: Meter, more: boolean): number => (more ? meter.known : Math.max(0, meter.known - COLUMNS));

const lit = (meter: Meter): number => barsOf(meter).filter((bar) => bar > 0).length;

/** Commits per day; where there have been few lately, per week or per month. */
export function readMeter(pages: readonly LogPage[], now: Date = new Date()): Meter {
  const day: Meter = measure(pages, "day", now);
  if (lit(day) >= ENOUGH) return day;
  const others: Meter[] = [measure(pages, "week", now), measure(pages, "month", now)];
  return others.find((meter) => lit(meter) >= ENOUGH) ?? [day, ...others].reduce((best, meter) => (lit(meter) > lit(best) ? meter : best));
}

/** Commits in the bars that are shown. */
export function commitsIn(meter: Meter, back = 0): number {
  let commits = 0;
  for (let slot = 0; slot < COLUMNS; slot++) commits += meter.spans.get(columnAt(slot, back))?.commits ?? 0;
  return commits;
}

/** First and last day of the span that many bars ago. */
function daysOf(unit: MeterUnit, column: number, now: Date): [Date, Date] {
  const [year, month, day] = [now.getFullYear(), now.getMonth(), now.getDate()];
  if (unit === "month") return [new Date(year, month - column, 1), column === 0 ? now : new Date(year, month - column + 1, 0)];
  const last: Date = new Date(year, month, day - column * (unit === "week" ? 7 : 1));
  return [unit === "week" ? new Date(last.getFullYear(), last.getMonth(), last.getDate() - 6) : last, last];
}

/** "commits, last 30 days", or from when to when for those before. */
export function describeMeter({ unit, known, whole }: Meter, back = 0, now: Date = new Date()): string {
  if (back > 0) return formatDays(daysOf(unit, back + COLUMNS - 1, now)[0], daysOf(unit, back, now)[1]);
  const shown: number = whole ? COLUMNS : Math.min(COLUMNS, known);
  return shown === 1 ? `commits ${unit === "day" ? "today" : `this ${unit}`}` : `commits, last ${shown} ${unit}s`;
}

/** When the bar is: "Wed, 30 Dec 2026", or the days of a week, or a month. */
export function describeColumn(unit: MeterUnit, column: number, now: Date = new Date()): string {
  const [first, last] = daysOf(unit, column, now);
  return unit === "week" ? formatDays(first, last) : unit === "day" ? formatWeekday(first) : formatMonth(first);
}
