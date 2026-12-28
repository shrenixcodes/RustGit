import type { LogPage } from "../services/types";

/** How many bars the meter has, and how many squares a bar. */
export const COLUMNS = 30;
export const ROWS = 8;

export type MeterUnit = "day" | "week" | "month";

export interface Meter {
  unit: MeterUnit;
  /** Lit squares per bar, the oldest first; the last one is today, this week or this month. */
  bars: readonly number[];
  /** How many bars, from the last one back, are complete: the history is read page by page. */
  known: number;
  /** Commits in the known bars. */
  commits: number;
}

/** As many bars with something in them make a picture; with fewer the meter looks further back. */
const ENOUGH = 4;
/** No more commits than this are counted, however much of the history is loaded. */
const COUNTED = 20_000;
const DAY = 86_400_000;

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
  const counts: number[] = new Array<number>(COLUMNS).fill(0);
  let counted = 0;
  let last: number | null = null;
  for (const page of pages) {
    for (const commit of page.commits) {
      if (++counted > COUNTED) break;
      last = commit.committerTime;
      // A clock that is ahead writes commits of tomorrow.
      const column: number = Math.max(0, ago(last, unit, now));
      if (column < COLUMNS) counts[column] = (counts[column] as number) + 1;
    }
  }
  const more: boolean = pages.at(-1)?.hasMore === true || counted > COUNTED;
  // The day of the last commit that is loaded may have more of them.
  const known: number = more && last !== null ? Math.min(COLUMNS, Math.max(1, ago(last, unit, now))) : COLUMNS;
  const shown: number[] = counts.map((count, column) => (column < known ? count : 0));
  const most: number = Math.max(ROWS, ...shown);
  return {
    unit,
    known,
    commits: shown.reduce((sum, count) => sum + count, 0),
    bars: shown.map((count) => (count === 0 ? 0 : Math.max(1, Math.round((count / most) * ROWS)))).reverse(),
  };
}

const lit = (meter: Meter): number => meter.bars.filter((bar) => bar > 0).length;

/** Commits per day; where there have been few lately, per week or per month. */
export function readMeter(pages: readonly LogPage[], now: Date = new Date()): Meter {
  const day: Meter = measure(pages, "day", now);
  if (lit(day) >= ENOUGH) return day;
  const others: Meter[] = [measure(pages, "week", now), measure(pages, "month", now)];
  return others.find((meter) => lit(meter) >= ENOUGH) ?? [day, ...others].reduce((best, meter) => (lit(meter) > lit(best) ? meter : best));
}

/** "commits, last 30 days" */
export function describeMeter({ unit, known }: Meter): string {
  return known === 1 ? `commits ${unit === "day" ? "today" : `this ${unit}`}` : `commits, last ${known} ${unit}s`;
}
