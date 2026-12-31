import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type WheelEvent } from "react";
import { useAuthorNames } from "../services/github";
import { useLogPages } from "../services/queries";
import { useUi } from "../stores/ui";
import { focusThread } from "../thread/focusThread";
import { parseThreadSearch } from "../thread/searchQuery";
import { COLUMNS, COUNTED, ROWS, blend, boundsOf, colourPeople, commitsIn, dayOf, daysAt, describeDay, describeMeter, furthest, levelOf, readMeter, rowOf, weekOf, type Day, type Meter, type Person } from "./meter";

/** The history as it is shown when nobody searches. */
const EVERYTHING = parseThreadSearch("");
/** How far the wheel turns for one week, in px. Sideways the weeks stay under the fingers. */
const WHEEL_STEP = 25;
const SWIPE_STEP = 8;
/** What a wheel that counts in lines means by one, in px. */
const LINE = 33;
/** This many weeks are read ahead of those that are shown. */
const AHEAD = 4;
/** To fill the weeks that are shown at first, no more is read than this. Turned back, the meter reads on. */
const GLANCE = 1_200;
/** More names than this are only counted. */
const NAMES = 4;
/** GitHub is asked for names once the pointer has rested on a day for this long, in ms. */
const REST = 150;
const NOBODY: Day["people"] = [];
/** By level, see `levelOf`. */
const BRIGHTNESS = [0, 0.68, 0.79, 0.9, 1] as const;

const square = (slot: number, row: number): string => `M${slot * 8} ${row * 8}h6v6h-6z`;

const count = (commits: number): string => `${commits === 0 ? "no" : commits.toLocaleString("en")} ${commits === 1 ? "commit" : "commits"}`;

/**
 * A square for every day, in the colour of who committed. The wheel leads to
 * the weeks before, and a click to the commits of a day in the history.
 */
export function CommitMeter({ repositoryId }: { repositoryId: number }) {
  const log = useLogPages(repositoryId, EVERYTHING);
  const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = log;
  const pages = log.data?.pages;
  const meter: Meter = useMemo(() => readMeter(pages ?? []), [pages]);
  const colours: ReadonlyMap<Person, number> = useMemo(() => colourPeople(repositoryId, meter), [repositoryId, meter]);
  const loaded: number = useMemo(() => (pages ?? []).reduce((sum, page) => sum + page.commits.length, 0), [pages]);
  const more: boolean = hasNextPage && loaded < COUNTED && !isFetchNextPageError;
  const limit: number = furthest(meter, more);

  const frame = useRef<HTMLDivElement>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  /** Turned, but not yet by a whole week. */
  const turned = useRef<number>(0);
  const [wanted, setWanted] = useState<number>(0);
  const back: number = Math.min(wanted, limit);
  /** The square that is pointed at, by its place, and where to say so on the screen. */
  const [at, setAt] = useState<{ slot: number; row: number; x: number; y: number } | null>(null);

  const lacking: boolean = back > 0 ? weekOf(meter, meter.known) < back + COLUMNS + AHEAD : loaded < GLANCE && weekOf(meter, meter.known) < COLUMNS;
  useEffect(() => {
    if (lacking && more && !isFetching) void fetchNextPage();
  }, [lacking, more, isFetching, fetchNextPage]);

  const days: number = at === null ? 0 : daysAt(meter, at.slot, at.row, back);
  const day: Day | null = dayOf(meter, days);
  const names = useNames(repositoryId, at === null ? NOBODY : (day?.people ?? NOBODY));

  useLayoutEffect(() => {
    const element: HTMLDivElement | null = tooltip.current;
    if (element === null || at === null) return;
    const edge = 8;
    const width: number = element.offsetWidth;
    const height: number = element.offsetHeight;
    const half: number = width / 2;
    const minX: number = Math.min(edge + half, window.innerWidth / 2);
    const maxX: number = Math.max(minX, window.innerWidth - edge - half);
    const left: number = Math.max(minX, Math.min(at.x, maxX));
    const box: DOMRect | undefined = frame.current?.getBoundingClientRect();
    const fitsBelow: boolean = at.y + height <= window.innerHeight - edge;
    const above: number = box === undefined ? at.y : box.top - height - edge;
    const top: number = fitsBelow || above < edge ? Math.max(edge, Math.min(at.y, window.innerHeight - height - edge)) : above;
    element.style.left = `${left}px`;
    element.style.top = `${top}px`;
  }, [at, names]);

  if (pages === undefined) return <div role="img" aria-label="Commits"><Squares meter={meter} colours={colours} back={0} at={null} /></div>;

  const point = (slot: number, row: number): void => {
    const box: DOMRect | undefined = frame.current?.getBoundingClientRect();
    if (box !== undefined) setAt({ slot, row, x: box.left + slot * 8 + 3, y: box.bottom + 8 });
  };
  const placeOf = (event: MouseEvent<HTMLDivElement>): [slot: number, row: number] => {
    const box: DOMRect = event.currentTarget.getBoundingClientRect();
    const within = (offset: number, places: number): number => Math.max(0, Math.min(places - 1, Math.floor((offset + 1) / 8)));
    return [within(event.clientX - box.left, COLUMNS), within(event.clientY - box.top, ROWS)];
  };
  const onPointer = (event: MouseEvent<HTMLDivElement>): void => point(...placeOf(event));
  const show = (which: number): void => {
    const oid: string | null = dayOf(meter, which)?.oid ?? null;
    if (oid === null) return;
    useUi.getState().revealDay(oid, boundsOf(meter, which));
    focusThread();
  };
  const onWheel = (event: WheelEvent<HTMLDivElement>): void => {
    // With Ctrl the wheel zooms.
    if (event.ctrlKey) return;
    onPointer(event);
    const unit: number = event.deltaMode === 0 ? 1 : LINE;
    const sideways: boolean = Math.abs(event.deltaX) > Math.abs(event.deltaY);
    turned.current += sideways ? (-event.deltaX * unit) / SWIPE_STEP : (event.deltaY * unit) / WHEEL_STEP;
    const weeks: number = Math.trunc(turned.current);
    turned.current -= weeks;
    if (weeks !== 0) setWanted((now) => Math.max(0, Math.min(limit, Math.min(now, limit) + weeks)));
  };
  const oldest: number = daysAt(meter, 0, 0, limit);
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      show(days);
      return;
    }
    const steps: Record<string, number> = { ArrowUp: days + 1, ArrowDown: days - 1, ArrowLeft: days + 7, ArrowRight: days - 7, PageUp: days + COLUMNS * 7, PageDown: days - COLUMNS * 7, Home: oldest, End: 0 };
    const asked: number | undefined = steps[event.key];
    if (asked === undefined) return;
    event.preventDefault();
    const next: number = Math.max(0, Math.min(oldest, asked));
    const week: number = weekOf(meter, next);
    const first: number = Math.min(week, Math.max(back, week - COLUMNS + 1));
    setWanted(first);
    point(first + COLUMNS - 1 - week, rowOf(meter, next));
  };

  const label: string = meter.days.size === 0 ? "no commits yet" : describeMeter(meter, back);
  const when: string = describeDay(meter, days);
  const what: string = days < 0 ? "still to come" : day === null ? "not read yet" : count(day.commits);
  return (
    <div
      ref={frame}
      role="slider"
      tabIndex={0}
      aria-label={`${commitsIn(meter, back).toLocaleString("en")} ${label}`}
      aria-description="Up and down move by a day, left and right by a week. Enter shows the commits of the day."
      aria-valuemin={-oldest}
      aria-valuemax={0}
      aria-valuenow={0 - Math.max(0, days)}
      aria-valuetext={`${when}: ${[what, ...names.map(({ text }) => text)].join(", ")}`}
      onPointerEnter={onPointer}
      onPointerMove={onPointer}
      onPointerLeave={() => setAt(null)}
      onClick={(event) => show(daysAt(meter, ...placeOf(event), back))}
      onWheel={onWheel}
      onKeyDown={onKeyDown}
      onBlur={() => setAt(null)}
      className={`flex h-full flex-col justify-between rounded-sm outline-offset-4 ${at !== null && day !== null && day.commits > 0 ? "cursor-pointer" : ""}`}
    >
      <Squares meter={meter} colours={colours} back={back} at={at} />
      <span className="rg-print truncate">{label}</span>
      {at !== null && (
        <div
          ref={tooltip}
          aria-hidden
          style={{ left: at.x, top: at.y }}
          className="rg-popover-anim pointer-events-none fixed z-50 w-max max-w-80 -translate-x-1/2 rounded-lg border border-border bg-elevated px-2.5 py-1.5 text-sm text-fg shadow-popover"
        >
          <p className="break-words">
            <span className="font-semibold">{what}</span>
            {names.map(({ text, person }, index) => (
              <span key={person?.email || `${person?.name ?? "more"}-${index}`}>
                {", "}
                {/* On a piece of the display, where these colours belong. */}
                {person !== null && (
                  <svg width={12} height={12} className="mr-1 inline-block rounded-xs align-[-2px]">
                    <path d="M0 0h12v12h-12z" fill="var(--rg-screen)" />
                    <path d="M3 3h6v6h-6z" fill={`var(--rg-screen-person-${colours.get(person) ?? 0})`} />
                  </svg>
                )}
                {text}
              </span>
            ))}
          </p>
          <p className="text-fg-muted">
            {when}
            {day !== null && day.commits > 0 && " · click to show"}
          </p>
        </div>
      )}
    </div>
  );
}

function Squares({ meter, colours, back, at }: { meter: Meter; colours: ReadonlyMap<Person, number>; back: number; at: { slot: number; row: number } | null }) {
  const { dark, unread, lit } = useMemo(() => {
    let none = "";
    let unknown = "";
    /** One path per colour and brightness. */
    const paths: Map<string, { fill: string; opacity: number; d: string }> = new Map();
    for (let slot = 0; slot < COLUMNS; slot++) {
      for (let row = 0; row < ROWS; row++) {
        const days: number = daysAt(meter, slot, row, back);
        if (days < 0) continue;
        const day: Day | null = dayOf(meter, days);
        if (day === null) unknown += square(slot, row);
        else none += square(slot, row);
        if (day === null || day.commits === 0) continue;
        const fill: string = blend(day.people, colours);
        const opacity: number = BRIGHTNESS[levelOf(day.commits)] ?? 1;
        const path = paths.get(`${fill} ${opacity}`) ?? { fill, opacity, d: "" };
        path.d += square(slot, row);
        paths.set(`${fill} ${opacity}`, path);
      }
    }
    return { dark: none, unread: unknown, lit: [...paths] };
  }, [meter, colours, back]);
  const hoveredDays: number | null = at === null ? null : daysAt(meter, at.slot, at.row, back);
  const hoveredPeople: Day["people"] = hoveredDays === null || hoveredDays < 0 ? NOBODY : (dayOf(meter, hoveredDays)?.people ?? NOBODY);
  // Matches `blend` in meter.ts: a square is white only when more than 2 distinct colours are present.
  const hoveredWhite: boolean = new Set(hoveredPeople.map(({ person }) => colours.get(person) ?? 0)).size > 2;
  return (
    <svg aria-hidden width={COLUMNS * 8 - 2} height={ROWS * 8 - 2} shapeRendering="crispEdges" className="block shrink-0">
      <path d={dark} fill="var(--rg-screen-off)" />
      <path d={unread} fill="var(--rg-screen-off)" fillOpacity={0.5} />
      {lit.map(([key, { fill, opacity, d }]) => (
        <path key={key} d={d} fill={fill} fillOpacity={opacity} />
      ))}
      {/* The square that is pointed at keeps its colour, only lighter, or darker where it is white. */}
      {at !== null && hoveredDays !== null && hoveredDays >= 0 && <path d={square(at.slot, at.row)} fill={hoveredWhite ? "var(--rg-screen)" : "var(--rg-screen-strong)"} fillOpacity={0.35} />}
    </svg>
  );
}

/** What to call them: by their GitHub accounts where those are known, otherwise by the names in the commits. */
function useNames(repositoryId: number, people: Day["people"]): Array<{ text: string; person: Person | null }> {
  const [rested, setRested] = useState<Day["people"]>(NOBODY);
  useEffect(() => {
    const timer: number = window.setTimeout(() => setRested(people), REST);
    return () => window.clearTimeout(timer);
  }, [people]);
  const named = people.slice(0, NAMES);
  const known: string[] = useAuthorNames(repositoryId, named.map(({ person }) => person), rested === people);
  const names: Array<{ text: string; person: Person | null }> = named.map(({ person, commits }, index) => {
    const name: string = known[index] ?? person.name;
    return { text: people.length > 1 ? `${name} ${commits.toLocaleString("en")}` : name, person };
  });
  return people.length > NAMES ? [...names, { text: `${people.length - NAMES} more`, person: null }] : names;
}
