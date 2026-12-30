import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type WheelEvent } from "react";
import { useAuthorNames } from "../services/github";
import { useLogPages } from "../services/queries";
import { parseThreadSearch } from "../thread/searchQuery";
import { COLUMNS, COUNTED, ROWS, barsOf, columnAt, commitsIn, describeColumn, describeMeter, furthest, readMeter, spanAt, type Meter, type Person, type Span } from "./meter";

/** The history as it is shown when nobody searches. */
const EVERYTHING = parseThreadSearch("");
const EVERY_SQUARE: string = squares(new Array<number>(COLUMNS).fill(ROWS), 0);
/** How far the wheel turns for one bar, in px. Sideways the bars stay under the fingers. */
const WHEEL_STEP = 25;
const SWIPE_STEP = 8;
/** What a wheel that counts in lines means by one, in px. */
const LINE = 33;
/** This many bars are read ahead of those that are shown. */
const AHEAD = 10;
/** More names than this are only counted. */
const NAMES = 4;
/** GitHub is asked for names once the pointer has rested on a bar for this long, in ms. */
const REST = 150;
const NOBODY: readonly Person[] = [];

/** A path of squares: the lowest `bars[n]` ones of every column. */
function squares(bars: readonly number[], first: number): string {
  return bars.flatMap((bar, column) => Array.from({ length: bar }, (_, row) => `M${(first + column) * 8} ${(ROWS - 1 - row) * 8}h6v6h-6z`)).join("");
}

const count = (commits: number): string => `${commits === 0 ? "no" : commits.toLocaleString("en")} ${commits === 1 ? "commit" : "commits"}`;

/** How much has been going on, day by day. The wheel leads to the days before, and each says who committed. */
export function CommitMeter({ repositoryId }: { repositoryId: number }) {
  const log = useLogPages(repositoryId, EVERYTHING);
  const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = log;
  const pages = log.data?.pages;
  const meter: Meter | null = useMemo(() => (pages === undefined ? null : readMeter(pages)), [pages]);
  const loaded: number = useMemo(() => (pages ?? []).reduce((sum, page) => sum + page.commits.length, 0), [pages]);
  const more: boolean = hasNextPage && loaded < COUNTED && !isFetchNextPageError;
  const limit: number = meter === null ? 0 : furthest(meter, more);

  const frame = useRef<HTMLDivElement>(null);
  /** Turned, but not yet by a whole bar. */
  const turned = useRef<number>(0);
  const [wanted, setWanted] = useState<number>(0);
  const back: number = Math.min(wanted, limit);
  /** The bar that is pointed at, by its place, and where to say so on the screen. */
  const [at, setAt] = useState<{ slot: number; x: number; y: number } | null>(null);

  const lacking: boolean = back > 0 && meter !== null && meter.known < back + COLUMNS + AHEAD;
  useEffect(() => {
    if (lacking && more && !isFetching) void fetchNextPage();
  }, [lacking, more, isFetching, fetchNextPage]);

  const column: number = columnAt(at?.slot ?? COLUMNS - 1, back);
  const span: Span | null = meter === null ? null : spanAt(meter, column);
  const names: string[] = useNames(repositoryId, at === null ? NOBODY : (span?.people ?? NOBODY));
  if (meter === null) return <div role="img" aria-label="Commits"><Squares bars={[]} back={0} slot={null} /></div>;

  const point = (slot: number): void => {
    const box: DOMRect | undefined = frame.current?.getBoundingClientRect();
    if (box !== undefined) setAt({ slot, x: box.left + slot * 8 + 3, y: box.bottom + 8 });
  };
  const onPointer = (event: MouseEvent<HTMLDivElement>): void => {
    const slot: number = Math.floor((event.clientX - event.currentTarget.getBoundingClientRect().left + 1) / 8);
    point(Math.max(0, Math.min(COLUMNS - 1, slot)));
  };
  const onWheel = (event: WheelEvent<HTMLDivElement>): void => {
    // With Ctrl the wheel zooms.
    if (event.ctrlKey) return;
    onPointer(event);
    const unit: number = event.deltaMode === 0 ? 1 : LINE;
    const sideways: boolean = Math.abs(event.deltaX) > Math.abs(event.deltaY);
    turned.current += sideways ? (-event.deltaX * unit) / SWIPE_STEP : (event.deltaY * unit) / WHEEL_STEP;
    const bars: number = Math.trunc(turned.current);
    turned.current -= bars;
    if (bars !== 0) setWanted((now) => Math.max(0, Math.min(limit, Math.min(now, limit) + bars)));
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const oldest: number = limit + COLUMNS - 1;
    const columns: Record<string, number> = { ArrowLeft: column + 1, ArrowRight: column - 1, PageUp: column + COLUMNS, PageDown: column - COLUMNS, Home: oldest, End: 0 };
    const asked: number | undefined = columns[event.key];
    if (asked === undefined) return;
    event.preventDefault();
    const next: number = Math.max(0, Math.min(oldest, asked));
    const first: number = Math.min(next, Math.max(back, next - COLUMNS + 1));
    setWanted(first);
    point(first + COLUMNS - 1 - next);
  };

  const label: string = meter.spans.size === 0 ? "no commits yet" : describeMeter(meter, back);
  const when: string = describeColumn(meter.unit, column);
  const what: string = span === null ? "not read yet" : count(span.commits);
  return (
    <div
      ref={frame}
      role="slider"
      tabIndex={0}
      aria-label={`${commitsIn(meter, back).toLocaleString("en")} ${label}`}
      aria-valuemin={-(limit + COLUMNS - 1)}
      aria-valuemax={0}
      aria-valuenow={0 - column}
      aria-valuetext={`${when}: ${[what, ...names].join(", ")}`}
      onPointerEnter={onPointer}
      onPointerMove={onPointer}
      onPointerLeave={() => setAt(null)}
      onWheel={onWheel}
      onKeyDown={onKeyDown}
      onBlur={() => setAt(null)}
      className="flex h-full flex-col justify-between rounded-sm outline-offset-4"
    >
      <Squares bars={barsOf(meter, back)} back={back} slot={at?.slot ?? null} />
      <span className="rg-print truncate">{label}</span>
      {at !== null && (
        <div
          aria-hidden
          style={{ left: at.x, top: at.y }}
          className="pointer-events-none fixed z-50 w-max max-w-80 -translate-x-1/2 rounded-lg border border-border bg-elevated px-2.5 py-1.5 text-sm text-fg shadow-popover"
        >
          <p className="break-words">
            <span className="font-semibold">{what}</span>
            {names.map((name) => `, ${name}`).join("")}
          </p>
          <p className="text-fg-muted">{when}</p>
        </div>
      )}
    </div>
  );
}

function Squares({ bars, back, slot }: { bars: readonly number[]; back: number; slot: number | null }) {
  // Only the present day, week or month is orange.
  const past: readonly number[] = back === 0 ? bars.slice(0, -1) : bars;
  return (
    <svg aria-hidden width={COLUMNS * 8 - 2} height={ROWS * 8 - 2} shapeRendering="crispEdges" className="block shrink-0">
      <path d={EVERY_SQUARE} fill="var(--rg-screen-off)" />
      {slot !== null && <path d={squares([ROWS], slot)} fill="var(--rg-screen-text)" fillOpacity={0.35} />}
      <path d={squares(past, 0)} fill="var(--rg-screen-push)" />
      {back === 0 && <path d={squares(bars.slice(-1), COLUMNS - 1)} fill="var(--rg-screen-now)" />}
    </svg>
  );
}

/** What to call them: by their GitHub accounts where those are known, otherwise by the names in the commits. */
function useNames(repositoryId: number, people: readonly Person[]): string[] {
  const [rested, setRested] = useState<readonly Person[]>(NOBODY);
  useEffect(() => {
    const timer: number = window.setTimeout(() => setRested(people), REST);
    return () => window.clearTimeout(timer);
  }, [people]);
  const known = useAuthorNames(repositoryId, people.slice(0, NAMES), rested === people);
  // One person can have several addresses.
  const names: string[] = [...new Map(known.map((name) => [name.toLowerCase(), name])).values()];
  return people.length > NAMES ? [...names, `${people.length - NAMES} more`] : names;
}
