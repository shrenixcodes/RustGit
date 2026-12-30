import { formatDays, formatWeekday } from "../features/history/time";
import type { LogPage } from "../services/types";

/** How many bars the meter shows at a time, and how many squares a bar has. */
export const COLUMNS = 30;
export const ROWS = 8;

export interface Person {
  name: string;
  email: string;
}

/** What was committed on one day. */
export interface Span {
  commits: number;
  /** Who wrote them, the most recent one first. */
  people: readonly Person[];
}

export interface Meter {
  /** By how many days ago; those without commits are not in it. */
  spans: ReadonlyMap<number, Span>;
  /** How many days, from today back, are complete: the history is read page by page. */
  known: number;
  /** Whether the history begins within the known ones. */
  whole: boolean;
}

/** No more commits than this are counted, however much of the history is loaded. */
export const COUNTED = 20_000;
const DAY = 86_400_000;
const NOTHING: Span = { commits: 0, people: [] };

const midnight = (date: Date): number => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** Days between the commit and now: 0 for today. A day with a change of the clocks is an hour shorter or longer. */
const ago = (seconds: number, now: Date): number => Math.round((midnight(now) - midnight(new Date(seconds * 1000))) / DAY);

/** Commits per day. */
export function readMeter(pages: readonly LogPage[], now: Date = new Date()): Meter {
  const spans: Map<number, { commits: number; people: Map<string, Person> }> = new Map();
  let counted = 0;
  let last: number | null = null;
  let oldest = 0;
  for (const page of pages) {
    for (const commit of page.commits) {
      if (++counted > COUNTED) break;
      // A clock that is ahead writes commits of tomorrow.
      const column: number = Math.max(0, ago(commit.committerTime, now));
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
    known,
    whole: !more,
    spans: new Map([...spans].filter(([column]) => column < known).map(([column, { commits, people }]) => [column, { commits, people: [...people.values()] }])),
  };
}

/** The day that many bars ago; null where the history has not been read. */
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

/** Commits in the bars that are shown. */
export function commitsIn(meter: Meter, back = 0): number {
  let commits = 0;
  for (let slot = 0; slot < COLUMNS; slot++) commits += meter.spans.get(columnAt(slot, back))?.commits ?? 0;
  return commits;
}

const dayAt = (column: number, now: Date): Date => new Date(now.getFullYear(), now.getMonth(), now.getDate() - column);

/** "commits, last 30 days", or from when to when for those before. */
export function describeMeter({ known, whole }: Meter, back = 0, now: Date = new Date()): string {
  if (back > 0) return formatDays(dayAt(back + COLUMNS - 1, now), dayAt(back, now));
  const shown: number = whole ? COLUMNS : Math.min(COLUMNS, known);
  return shown === 1 ? "commits today" : `commits, last ${shown} days`;
}

/** When the bar is: "Wed, 30 Dec 2026". */
export const describeColumn = (column: number, now: Date = new Date()): string => formatWeekday(dayAt(column, now));
