import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Button } from "../components/Button";
import { scrollerAround } from "../components/scroller";
import { lineHeightFor, usePreferences } from "../stores/preferences";
import { DiffLayoutChoice } from "./DiffLayoutChoice";
import { ChangeWord, FileName, countLines } from "./diffParts";
import { FileIndex, type ChangedFile } from "./FileIndex";
import { describeFiles, groupByFolder } from "./fileGroups";
import { readingLine } from "./reading";
import { FIRST_LINES } from "./ReadOnlyDiff";

export type { ChangedFile } from "./FileIndex";

/** Files that are listed at once, and with every "Show more". */
const LISTED = 300;
/** Diffs this close to the window are read and drawn; all others are only as high as they would be. */
const NEAR = 700;
/** While somebody scrolls, what has come close is looked at this often. */
const LOOK_MS = 60;
/** Unchanged lines around a change, and lines of a file that nobody counted. */
const AROUND = 6;
const UNKNOWN = 12;
/** Height of a name above its diff. */
const NAME = 32;

interface ChangedFilesProps {
  files: readonly ChangedFile[];
  /** Added to "4 files changed", such as "compared with the first parent". */
  note?: string | undefined;
  /** Renders the diff of a file. `height` is the room to keep while it is read. Has to stay the same function. */
  diff: (file: ChangedFile, height: number) => ReactNode;
}

/** How high the diff of a file will be, roughly. */
function expectedHeight({ additions, deletions, kind }: ChangedFile, lineHeight: number): number {
  if (additions === null) return 2 * lineHeight;
  if (additions === undefined) return UNKNOWN * lineHeight;
  const changed: number = additions + (deletions ?? 0);
  return Math.min(FIRST_LINES, changed + (kind === "added" || kind === "deleted" ? 0 : AROUND)) * lineHeight;
}

function initialNear(files: readonly ChangedFile[], lineHeight: number): ReadonlySet<string> {
  const first: Set<string> = new Set();
  let height = 0;
  for (const file of files) {
    if (height > 2 * NEAR) break;
    first.add(file.path);
    height += NAME + expectedHeight(file, lineHeight);
  }
  return first;
}

function sameFileList(a: readonly ChangedFile[], b: readonly ChangedFile[]): boolean {
  return a.length === b.length && a.every((file, index) => file.path === b[index]?.path && file.originalPath === b[index]?.originalPath);
}

/** The files of a commit, a stash or a comparison: an index on the left, and all their diffs one below the other. */
export function ChangedFiles({ files, note, diff }: ChangedFilesProps) {
  const id: string = useId();
  const lineHeight: number = lineHeightFor(usePreferences((state) => state.personality));
  const [listed, setListed] = useState<number>(LISTED);
  const groups = useMemo(() => groupByFolder(files.slice(0, listed)), [files, listed]);
  const shown: readonly ChangedFile[] = useMemo(() => groups.flatMap((group) => group.files), [groups]);
  const column = useRef<HTMLDivElement>(null);

  // What is close to the window. The first files are known to be before anything is measured.
  const [near, setNear] = useState<ReadonlySet<string>>(() => initialNear(shown, lineHeight));
  const heights = useRef<Map<string, number>>(new Map());
  const prevFiles = useRef<readonly ChangedFile[]>(files);
  useEffect(() => {
    if (prevFiles.current === files) return;
    const same: boolean = sameFileList(prevFiles.current, files);
    prevFiles.current = files;
    if (same) return;
    heights.current.clear();
    setListed(LISTED);
    const nextShown: readonly ChangedFile[] = groupByFolder(files.slice(0, LISTED)).flatMap((group) => group.files);
    setNear(initialNear(nextShown, lineHeight));
  }, [files, lineHeight]);

  useEffect(() => {
    const element: HTMLDivElement | null = column.current;
    if (element === null || typeof IntersectionObserver === "undefined") return;
    const close: Set<string> = new Set();
    let hasIntersected = false;
    let timer = 0;
    const look = (): void => {
      timer = 0;
      // Avoid wiping the pre-seeded initial diffs when an initial observer batch reports no intersections yet.
      if (!hasIntersected && close.size === 0) return;
      setNear((current) => (current.size === close.size && [...close].every((path) => current.has(path)) ? current : new Set(close)));
    };
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting, boundingClientRect } of entries) {
          const path: string = (target as HTMLElement).dataset.file as string;
          if (isIntersecting) {
            hasIntersected = true;
            close.add(path);
          } else if (close.delete(path)) {
            heights.current.set(path, boundingClientRect.height - NAME);
          }
        }
        if (timer === 0) timer = window.setTimeout(look, LOOK_MS);
      },
      { root: scrollerAround(element), rootMargin: `${NEAR}px 0px` },
    );
    for (const section of element.querySelectorAll("[data-file]")) observer.observe(section);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [shown]);

  const { current, goTo } = useReading(column, files, shown);
  const more: number = files.length - listed;
  const showMore = more > 0 && (
    <Button variant="text" onClick={() => setListed(listed + LISTED)} className="mt-2 -ml-2">
      Show {Math.min(LISTED, more).toLocaleString("en")} more {more === 1 ? "file" : "files"}
    </Button>
  );
  const summary: string = `${describeFiles(files)}${note === undefined ? "" : `, ${note}`}`;
  if (files.length === 0) return <p className="px-8 py-2 text-fg-muted">{summary}</p>;

  return (
    <div className="grid gap-x-6.5 @min-[700px]/page:grid-cols-(--rg-index)">
      <FileIndex id={id} groups={groups} current={current} onChoose={goTo} summary={summary} more={showMore} />
      <div ref={column} className="min-w-0 pb-8 @max-[700px]/page:pl-8">
        {/* Without a height of its own, and always in sight. */}
        <div className="sticky top-0 z-20 h-0">
          <div className="absolute top-0.5 right-16">
            <DiffLayoutChoice />
          </div>
        </div>
        {shown.map((file) => (
          <FileDiffPart key={file.path} file={file} near={near.has(file.path)} height={heights.current.get(file.path) ?? expectedHeight(file, lineHeight)} diff={diff} />
        ))}
        {showMore}
      </div>
    </div>
  );
}

const FileDiffPart = memo(function FileDiffPart({ file, near, height, diff }: { file: ChangedFile; near: boolean; height: number; diff: ChangedFilesProps["diff"] }) {
  const counts: string | null = file.additions === null ? "binary" : countLines(file.additions, file.deletions);
  return (
    <section data-file={file.path} aria-label={file.path} className="mb-3">
      <div className="sticky top-0 z-10 flex h-8 items-center gap-3.5 bg-canvas pr-52">
        <h3 title={file.path} className="flex min-w-0">
          <FileName path={file.path} />
        </h3>
        <ChangeWord kind={file.kind} />
        {file.originalPath != null && <span className="min-w-0 truncate text-fg-muted">from {file.originalPath}</span>}
        {/* The squares beside the name in the index say it as well. */}
        {counts !== null && <span className="rg-figures shrink-0 text-fg-muted @max-[860px]/page:hidden">{counts}</span>}
      </div>
      {near ? diff(file, height) : <div style={{ height }} />}
    </section>
  );
});

/** Which file is being read, and the way to another one. */
function useReading(column: RefObject<HTMLElement | null>, sourceFiles: readonly ChangedFile[], files: readonly ChangedFile[]): { current: string | null; goTo: (path: string) => void } {
  const [current, setCurrent] = useState<string | null>(files[0]?.path ?? null);
  /** The file somebody asked for: it stays at the top while the ones above it are read and grow. */
  const asked = useRef<string | null>(null);
  const prevSource = useRef<readonly ChangedFile[]>(sourceFiles);
  useEffect(() => {
    if (prevSource.current === sourceFiles) return;
    const same: boolean = sameFileList(prevSource.current, sourceFiles);
    prevSource.current = sourceFiles;
    if (same) return;
    asked.current = null;
    setCurrent(files[0]?.path ?? null);
  }, [sourceFiles, files]);
  const align = useCallback(
    (path: string): void => {
      const element: HTMLElement | null = column.current;
      const scroller: HTMLElement | null = scrollerAround(element);
      const section: Element | undefined = [...(element?.querySelectorAll("[data-file]") ?? [])].find((part) => (part as HTMLElement).dataset.file === path);
      if (scroller === null || section === undefined) return;
      scroller.scrollTop += section.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    },
    [column],
  );
  const goTo = useCallback(
    (path: string): void => {
      asked.current = path;
      setCurrent(path);
      align(path);
    },
    [align],
  );

  useLayoutEffect(() => {
    const element: HTMLElement | null = column.current;
    const scroller: HTMLElement | null = scrollerAround(element);
    if (element === null || scroller === null) return;
    const onScroll = (): void => {
      if (asked.current !== null) return;
      const { top, height } = scroller.getBoundingClientRect();
      const line: number = top + readingLine(scroller.scrollTop, scroller.scrollHeight - scroller.clientHeight, height, 2 * NAME);
      let reading: string | null = null;
      for (const section of element.querySelectorAll<HTMLElement>("[data-file]")) {
        if (reading !== null && section.getBoundingClientRect().top > line) break;
        reading = section.dataset.file ?? null;
      }
      setCurrent(reading);
    };
    const release = (): void => {
      asked.current = null;
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => asked.current !== null && align(asked.current));
    observer?.observe(element);
    scroller.addEventListener("scroll", onScroll, { passive: true });
    scroller.addEventListener("wheel", release, { passive: true });
    scroller.addEventListener("pointerdown", release, { passive: true, capture: true });
    scroller.addEventListener("keydown", release, { capture: true });
    return () => {
      observer?.disconnect();
      scroller.removeEventListener("scroll", onScroll);
      scroller.removeEventListener("wheel", release);
      scroller.removeEventListener("pointerdown", release, { capture: true });
      scroller.removeEventListener("keydown", release, { capture: true });
    };
  }, [column, files, align]);

  return { current, goTo };
}
