import { formatDays, formatWeekday } from "../features/history/time";
import type { LogPage } from "../services/types";

/** Every column is a week and every row one of its days, from Sunday on. */
export const COLUMNS = 30;
export const ROWS = 7;
/** Colours there are for people; see `--rg-screen-person-*`. */
export const COLOURS = 6;

export interface Person {
  name: string;
  email: string;
  /** Every name and address they have committed under, in small letters. */
  aliases: ReadonlySet<string>;
}

/** What was written on one day. */
export interface Day {
  commits: number;
  /** Who wrote it, whoever wrote most first. */
  people: ReadonlyArray<{ person: Person; commits: number }>;
  /** The first of the commits in the history. */
  oid: string | null;
}

export interface Meter {
  today: Date;
  /** By how many days ago; those without commits are not in it. */
  days: ReadonlyMap<number, Day>;
  /** How many days, from today back, are complete: the history is read page by page. */
  known: number;
  /** Whether the history begins within the known ones. */
  whole: boolean;
}

/** No more commits than this are counted, however much of the history is loaded. */
export const COUNTED = 20_000;
const DAY = 86_400_000;
const NOTHING: Day = { commits: 0, people: [], oid: null };

const midnight = (date: Date): number => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** Days between then and now: 0 for today. A day with a change of the clocks is an hour shorter or longer. */
const ago = (seconds: number, now: Date): number => Math.round((midnight(now) - midnight(new Date(seconds * 1000))) / DAY);

/** Commits per day, by the date that the history shows. */
export function readMeter(pages: readonly LogPage[], today: Date = new Date()): Meter {
  const days: Map<number, { commits: number; by: Map<Person, number>; oid: string }> = new Map();
  const people: Map<string, Person & { aliases: Set<string> }> = new Map();
  /** One person can have several addresses, or several names. */
  const personOf = (name: string, email: string): Person => {
    const aliases: readonly string[] = [email.toLowerCase(), name.toLowerCase()].filter((alias) => alias !== "");
    const person = aliases.map((alias) => people.get(alias)).find((known) => known !== undefined) ?? { name, email, aliases: new Set<string>() };
    for (const alias of aliases) {
      if (people.has(alias)) continue;
      people.set(alias, person);
      person.aliases.add(alias);
    }
    return person;
  };
  let counted = 0;
  let last: number | null = null;
  let oldest = 0;
  for (const page of pages) {
    for (const commit of page.commits) {
      if (++counted > COUNTED) break;
      // A clock that is ahead writes commits of tomorrow. Git stores any number as a date, also those that are none.
      const written: number = Math.max(0, ago(commit.authorTime, today));
      const made: number = Math.max(0, ago(commit.committerTime, today));
      if (!Number.isNaN(made)) last = made;
      if (Number.isNaN(written)) continue;
      oldest = Math.max(oldest, written);
      let day = days.get(written);
      if (day === undefined) days.set(written, (day = { commits: 0, by: new Map(), oid: commit.oid }));
      day.commits += 1;
      const person: Person = personOf(commit.authorName, commit.authorEmail);
      day.by.set(person, (day.by.get(person) ?? 0) + 1);
    }
  }
  const more: boolean = pages.at(-1)?.hasMore === true || counted > COUNTED;
  // The day of the last commit that is loaded may have more of them.
  const known: number = more && last !== null ? Math.max(1, last) : oldest + 1;
  return {
    today,
    known,
    whole: !more,
    days: new Map(
      [...days]
        .filter(([day]) => day < known)
        .map(([day, { commits, by, oid }]) => [day, { commits, oid, people: [...by].map(([person, count]) => ({ person, commits: count })).sort((a, b) => b.commits - a.commits) }]),
    ),
  };
}

/** What was written that many days ago; null where the history has not been read, and for days to come. */
export function dayOf(meter: Meter, days: number): Day | null {
  if (days < 0) return null;
  return meter.days.get(days) ?? (meter.whole || days < meter.known ? NOTHING : null);
}

/** How many days ago the square in that place is, with the weeks turned `back`. Below 0 are days to come. */
export const daysAt = ({ today }: Meter, slot: number, row: number, back: number): number => (back + COLUMNS - 1 - slot) * 7 + today.getDay() - row;

/** How many weeks ago a day was. */
export const weekOf = ({ today }: Meter, days: number): number => Math.floor((days + 6 - today.getDay()) / 7);

/** Where the square of a day is, counted from the top. */
export const rowOf = ({ today }: Meter, days: number): number => (((today.getDay() - days) % 7) + 7) % 7;

/** How many weeks back the meter goes. While there is `more` to read it goes on into what is not known yet. */
export const furthest = (meter: Meter, more: boolean): number => (more ? weekOf(meter, meter.known) + 1 : Math.max(0, weekOf(meter, meter.known - 1) - COLUMNS + 1));

/** Commits in the weeks that are shown. */
export function commitsIn(meter: Meter, back = 0): number {
  let commits = 0;
  for (let days = Math.max(0, daysAt(meter, COLUMNS - 1, ROWS - 1, back)); days <= daysAt(meter, 0, 0, back); days++) commits += meter.days.get(days)?.commits ?? 0;
  return commits;
}

/** How bright a day is, from 1 to 4. Not measured by the busiest one: turned back, a day stays as it was. */
export const levelOf = (commits: number): number => (commits >= 12 ? 4 : commits >= 6 ? 3 : commits >= 3 ? 2 : 1);

const dateOf = ({ today }: Meter, days: number): Date => new Date(today.getFullYear(), today.getMonth(), today.getDate() - days);

/** "commits, last 30 weeks", or from when to when for those before. */
export function describeMeter(meter: Meter, back = 0): string {
  if (back > 0) return formatDays(dateOf(meter, daysAt(meter, 0, 0, back)), dateOf(meter, daysAt(meter, COLUMNS - 1, ROWS - 1, back)));
  const weeks: number = meter.whole ? COLUMNS : Math.min(COLUMNS, Math.floor(meter.known / 7));
  return weeks > 1 ? `commits, last ${weeks} weeks` : meter.known === 1 ? "commits today" : `commits, last ${meter.known} days`;
}

/** "Wed, 30 Dec 2026" */
export const describeDay = (meter: Meter, days: number): string => formatWeekday(dateOf(meter, days));

/** When a day begins and ends, in Unix seconds. What a clock that is ahead has written belongs to today. */
export const boundsOf = (meter: Meter, days: number): { start: number; end: number } => ({
  start: dateOf(meter, days).getTime() / 1000,
  end: days === 0 ? Infinity : dateOf(meter, days - 1).getTime() / 1000,
});

/** The colours that people have, per repository. They keep them for as long as the app runs. */
const given: Map<number, Map<string, number>> = new Map();

/** A colour for everybody, those with the most commits first, so that they have one of their own. */
export function colourPeople(repositoryId: number, meter: Meter): ReadonlyMap<Person, number> {
  const totals: Map<Person, number> = new Map();
  for (const { people } of meter.days.values()) for (const { person, commits } of people) totals.set(person, (totals.get(person) ?? 0) + commits);
  const known: Map<string, number> = given.get(repositoryId) ?? new Map();
  given.set(repositoryId, known);
  let next: number = new Set(known.values()).size;
  return new Map(
    [...totals]
      .sort(([, a], [, b]) => b - a)
      .map(([person]) => {
        const colour: number = [...person.aliases].map((alias) => known.get(alias)).find((had) => had !== undefined) ?? next++;
        for (const alias of person.aliases) known.set(alias, colour);
        return [person, colour % COLOURS];
      }),
  );
}

/** More than this many colours in one square are mud. */
const BLENDED = 4;
/** Whoever took part has at least this share of the colour, or nobody would see it. */
const LEAST_SHARE = 0.25;

/** The colour of a day: that of who wrote it or, where they were several, theirs blended. */
export function blend(people: Day["people"], colours: ReadonlyMap<Person, number>): string {
  const all: number = people.reduce((sum, { commits }) => sum + commits, 0);
  let mixed = "";
  let weight = 0;
  for (const { person, commits } of people.slice(0, BLENDED)) {
    const colour = `var(--rg-screen-person-${colours.get(person) ?? 0})`;
    // In tenths: squares of the same colour are one path.
    const share: number = Math.round(Math.max(LEAST_SHARE, commits / all) * 10) / 10;
    weight += share;
    mixed = mixed === "" ? colour : `color-mix(in oklab, ${colour} ${Math.round((share / weight) * 100)}%, ${mixed})`;
  }
  return mixed;
}
