/** Git stores any number as a date; a JavaScript date ends in the year 275760. */
const LAST_SECOND = 8.64e12;
const MINUTE = 60;
const HOUR = 60 * MINUTE;

/** The interface is in English, so its dates are too, written the way the person's own English is. */
const LOCALE: string = navigator.language.startsWith("en") ? navigator.language : "en-GB";
const clock: Intl.DateTimeFormat = new Intl.DateTimeFormat(LOCALE, { timeStyle: "short" });
const seconds: Intl.DateTimeFormat = new Intl.DateTimeFormat(LOCALE, { timeStyle: "medium" });
const dayAndClock: Intl.DateTimeFormat = new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const day: Intl.DateTimeFormat = new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "short", year: "numeric" });
const weekday: Intl.DateTimeFormat = new Intl.DateTimeFormat(LOCALE, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const month: Intl.DateTimeFormat = new Intl.DateTimeFormat(LOCALE, { month: "long", year: "numeric" });
const complete: Intl.DateTimeFormat = new Intl.DateTimeFormat(LOCALE, { dateStyle: "full", timeStyle: "short" });

function dateOf(seconds: number): Date | null {
  return Number.isFinite(seconds) && Math.abs(seconds) <= LAST_SECOND ? new Date(seconds * 1000) : null;
}

/** Short time for a row: how long ago it was today, then the day it was. */
export function formatRelative(seconds: number, nowMs: number = Date.now()): string {
  const date: Date | null = dateOf(seconds);
  if (date === null) return "unknown date";
  const now: Date = new Date(nowMs);
  const age: number = Math.floor(nowMs / 1000) - seconds;
  if (age > -MINUTE && age < MINUTE) return "just now";
  if (age >= MINUTE && age < HOUR) return `${Math.floor(age / MINUTE)} min ago`;
  const midnight: number = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (age >= HOUR && (date.getTime() >= midnight || age < 6 * HOUR)) return `${Math.floor(age / HOUR)} h ago`;
  const yesterday: number = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  if (age > 0 && date.getTime() >= yesterday) return `Yesterday, ${clock.format(date)}`;
  return date.getFullYear() === now.getFullYear() ? dayAndClock.format(date) : day.format(date);
}

/** The complete date, for tooltips and details. */
export function formatAbsolute(seconds: number): string {
  const date: Date | null = dateOf(seconds);
  return date === null ? `unknown date (${seconds})` : complete.format(date);
}

/** One day, with its name. */
export const formatWeekday = (date: Date): string => weekday.format(date);

export const formatMonth = (date: Date): string => month.format(date);

/** From one day to another, without saying twice what they share. */
export const formatDays = (first: Date, last: Date): string => day.formatRange(first, last);

/** The time of day to the second, for a list of what has just happened. */
export function formatClock(milliseconds: number): string {
  return seconds.format(milliseconds);
}

/** Value for the `dateTime` attribute; absent when there is no such date. */
export function isoTime(seconds: number): string | undefined {
  return dateOf(seconds)?.toISOString();
}

/** Start of the local day for a `yyyy-mm-dd` date input value, in Unix seconds. */
export function dayStart(value: string): number | null {
  const date: Date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return null;
  // Engines roll impossible days over ("2026-02-30" becomes 2 March): refuse them.
  const [year, month, dayOfMonth] = value.split("-").map(Number);
  if (date.getFullYear() !== year || date.getMonth() + 1 !== month || date.getDate() !== dayOfMonth) return null;
  return Math.floor(date.getTime() / 1000);
}

/** End of the local day for a `yyyy-mm-dd` date input value, in Unix seconds. */
export function dayEnd(value: string): number | null {
  const start: number | null = dayStart(value);
  return start === null ? null : start + 24 * 3600 - 1;
}
