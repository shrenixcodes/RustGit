import { useMemo } from "react";
import { useLogPages } from "../services/queries";
import { parseThreadSearch } from "../thread/searchQuery";
import { COLUMNS, ROWS, describeMeter, readMeter, type Meter } from "./meter";

/** The history as it is shown when nobody searches: this reads nothing of its own. */
const EVERYTHING = parseThreadSearch("");
const EVERY_SQUARE: string = squares(new Array<number>(COLUMNS).fill(ROWS), 0);

/** A path of squares: the lowest `bars[n]` ones of every column. */
function squares(bars: readonly number[], first: number): string {
  return bars.flatMap((bar, column) => Array.from({ length: bar }, (_, row) => `M${(first + column) * 8} ${(ROWS - 1 - row) * 8}h6v6h-6z`)).join("");
}

/** How much has been going on, commit by commit. */
export function CommitMeter({ repositoryId }: { repositoryId: number }) {
  const pages = useLogPages(repositoryId, EVERYTHING).data?.pages;
  const meter: Meter | null = useMemo(() => (pages === undefined ? null : readMeter(pages)), [pages]);
  const label: string = meter === null ? "" : meter.commits === 0 ? "no commits yet" : describeMeter(meter);
  return (
    <div role="img" aria-label={meter === null ? "Commits" : `${meter.commits.toLocaleString("en")} ${label}`} title={meter === null ? undefined : `${meter.commits.toLocaleString("en")} ${label}`} className="flex h-full flex-col justify-between">
      <svg aria-hidden width={COLUMNS * 8 - 2} height={ROWS * 8 - 2} shapeRendering="crispEdges" className="block shrink-0">
        <path d={EVERY_SQUARE} fill="var(--rg-screen-off)" />
        {meter !== null && (
          <>
            <path d={squares(meter.bars.slice(0, -1), 0)} fill="var(--rg-screen-push)" />
            <path d={squares(meter.bars.slice(-1), COLUMNS - 1)} fill="var(--rg-screen-now)" />
          </>
        )}
      </svg>
      <span className="rg-print">{label}</span>
    </div>
  );
}
