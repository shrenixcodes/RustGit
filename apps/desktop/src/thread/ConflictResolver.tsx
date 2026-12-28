import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowDown } from "lucide-react";
import { Button } from "../components/Button";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { ErrorNotice } from "../components/ErrorNotice";
import { FIELD } from "../components/Input";
import { SegmentedControl, type SegmentOption } from "../components/SegmentedControl";
import { languageOf, type Language } from "../features/changes/highlight";
import { useConflictVersions, useReopenConflict, useResolveConflict } from "../services/queries";
import type { ConflictResolution, ConflictSide, ConflictVersions, InProgress, StatusSnapshot } from "../services/types";
import { notify } from "../stores/notices";
import { useUi } from "../stores/ui";
import { ConflictBlocks, CONTEXT_LINES } from "./ConflictBlocks";
import { alignTexts, foldSame, linesOf, type SidePart } from "./conflictLines";
import {
  assemble,
  conflictCount,
  hasConflictMarkers,
  lineEnding,
  parseConflicts,
  plainBreaks,
  resolveBlock,
  restoreLineEndings,
  sameConflicts,
  type BlockResolution,
  type Choice,
  type ConflictDraft,
  type ConflictSegment,
  type Segment,
} from "./conflicts";
import { FileName } from "./diffParts";
import { SideHeads, SideRows, type SideColumn, type SideName } from "./SideLines";

type View = "blocks" | "result" | "versions";

interface ConflictResolverProps {
  repositoryId: number;
  path: string;
  status: StatusSnapshot;
  onBack: () => void;
}

/**
 * Resolves one conflicted file: a choice at every conflict, the file that
 * comes out, and the versions it came from. The file counts as resolved only
 * when Git no longer reports the conflict. Unfinished work stays in the UI
 * store, so leaving is harmless.
 */
export function ConflictResolver({ repositoryId, path, status, onBack }: ConflictResolverProps) {
  const versions = useConflictVersions(repositoryId, path);
  const root = useRef<HTMLDivElement>(null);
  // It takes the place of the list of changes, and the keyboard goes with it.
  useEffect(() => root.current?.focus(), []);

  const resolve = useResolveConflict(repositoryId);
  const reopen = useReopenConflict(repositoryId);
  const [stillConflicted, setStillConflicted] = useState<boolean>(false);
  const submit = (resolution: ConflictResolution, done: string, basedOn: string): Promise<void> => {
    setStillConflicted(false);
    return resolve.mutateAsync({ path, basedOn, resolution }).then(
      (now: StatusSnapshot) => {
        // Trust Git, not the click: the file must have left the conflicted set.
        if (now.files.some((file) => file.path === path && file.conflicted)) {
          setStillConflicted(true);
          return;
        }
        notify(done, { action: { label: "Undo", run: () => reopen.mutate(path) } });
        onBack();
      },
      // Shown below, from the mutation itself.
      () => {},
    );
  };
  const problem: ReactNode = stillConflicted ? (
    <p role="alert" className="text-danger">
      Git still reports a conflict in {path}, so it is not resolved.
    </p>
  ) : resolve.error?.kind === "stale_diff" ? (
    <p role="alert" className="text-warning">
      The file changed on disk in the meantime, so nothing was written. Look at it again before you mark it resolved.
    </p>
  ) : (
    resolve.error !== null && <ErrorNotice title="The file is not resolved" error={resolve.error} />
  );

  const back = (
    <Button variant="text" onClick={onBack} className="-ml-2">
      <ArrowLeft aria-hidden className="size-4" /> Changes
    </Button>
  );
  const parts = { path, busy: resolve.isPending, back, problem, submit };
  const data: ConflictVersions | undefined = versions.data;
  return (
    <div
      ref={root}
      tabIndex={-1}
      className="flex h-full flex-col outline-none"
      onKeyDown={(event) => {
        // Escape goes back to the list of changes (dialogs handle their own Escape).
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onBack();
      }}
    >
      {data === undefined ? (
        <>
          <Head path={path} back={back} />
          <div className="pr-5 pl-8">
            {versions.isError ? <ErrorNotice title="Could not read the conflict" error={versions.error} /> : <p className="rg-late py-2 text-fg-muted">Reading the conflict…</p>}
          </div>
        </>
      ) : data.oursSize === null || data.theirsSize === null ? (
        <DeletedFile {...parts} versions={data} />
      ) : data.binary || data.tooLarge ? (
        <OpaqueFile {...parts} versions={data} />
      ) : (
        <TextFile {...parts} versions={data} repositoryId={repositoryId} inProgress={status.inProgress} />
      )}
    </div>
  );
}

interface PartProps {
  path: string;
  versions: ConflictVersions;
  busy: boolean;
  back: ReactNode;
  problem: ReactNode;
  submit: (resolution: ConflictResolution, done: string, basedOn: string) => Promise<void>;
}

function Head({ path, back, children }: { path: string; back: ReactNode; children?: ReactNode }) {
  return (
    // As high as the key that closes the page, and beside it.
    <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 pt-3.5 pr-16 pb-3 pl-8">
      {back}
      <h2 className="min-w-0 flex-1 basis-40 text-lg">
        <FileName path={path} />
      </h2>
      {children}
    </header>
  );
}

function Foot({ problem, children }: { problem: ReactNode; children: ReactNode }) {
  return (
    <footer className="shrink-0 border-t border-divider py-3 pr-5 pl-8">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">{children}</div>
      {problem !== false && <div className="mt-2">{problem}</div>}
    </footer>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} byte${bytes === 1 ? "" : "s"}`;
  const units: readonly string[] = ["KB", "MB", "GB"];
  let value: number = bytes / 1000;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

/** One side has the file and the other has deleted it: there is one question, and two answers. */
function DeletedFile({ path, versions, busy, back, problem, submit }: PartProps) {
  const { base, ours, theirs, oursSize, theirsSize, workingId } = versions;
  const gone: ConflictSide = oursSize === null ? "ours" : "theirs";
  const kept: ConflictSide | null = oursSize !== null ? "ours" : theirsSize !== null ? "theirs" : null;
  const text: string | null = kept === "ours" ? ours : theirs;
  const comparison = useMemo(() => {
    if (kept === null || text === null) return null;
    const before: string[] = linesOf(base ?? "");
    const after: string[] = linesOf(text);
    const columns: SideColumn[] = [
      { side: "base", cell: 0, lines: before },
      { side: kept, cell: 1, lines: after },
    ];
    return { parts: foldSame(alignTexts(before, [after]), CONTEXT_LINES), columns };
  }, [base, text, kept]);
  const label: string = kept === "ours" ? versions.oursLabel : versions.theirsLabel;
  return (
    <>
      <Head path={path} back={back} />
      <p className="shrink-0 pr-5 pb-2 pl-8">
        <strong className="font-bold">
          {kept === null ? "Both sides deleted or renamed this file." : gone === "ours" ? "Ours deleted this file, and theirs changed it." : "Theirs deleted this file, and ours changed it."}
        </strong>{" "}
        <span className="text-fg-secondary">{kept !== null && "Here is what the change was."}</span>
      </p>
      <div className="min-h-0 flex-1 overflow-y-auto pb-4 pl-8">
        {comparison === null ? (
          kept !== null && <p className="text-fg-muted">{versions.binary ? "This is a binary file, so there is no text to show." : "This file is too large to be shown here."}</p>
        ) : (
          <>
            <SideHeads
              sides={[
                { side: "base", label: "the last version both had" },
                { side: kept as SideName, label },
              ]}
            />
            <SideRows parts={comparison.parts} columns={comparison.columns} language={languageOf(path)} numbers />
          </>
        )}
      </div>
      <Foot problem={problem}>
        {kept !== null && (
          <Button
            disabled={busy}
            // What was edited on disk meanwhile is part of the file that is kept.
            onClick={() => void submit(versions.working === "" ? { kind: kept } : { kind: "on_disk" }, `${path} stays.`, workingId)}
          >
            Keep the file
          </Button>
        )}
        <Button variant="danger-text" disabled={busy} onClick={() => void submit({ kind: gone }, `${path} is deleted.`, workingId)}>
          Delete the file
        </Button>
      </Foot>
    </>
  );
}

/** Its content cannot be shown, so one version is taken as it is. */
function OpaqueFile({ path, versions, busy, back, problem, submit }: PartProps) {
  const take = (side: ConflictSide, size: number, label: string): ReactNode => (
    <div className="flex items-center gap-3 rounded-lg bg-fill py-2 pr-2 pl-3">
      <span aria-hidden className={`h-1 w-4 shrink-0 ${side === "ours" ? "bg-ours" : "bg-theirs"}`} />
      <span className="min-w-0 flex-1 truncate" title={label}>
        <strong className="font-bold">{side === "ours" ? "Ours" : "Theirs"}</strong> <span className="text-fg-secondary">{label}</span>
      </span>
      <span className="rg-figures shrink-0 text-fg-muted">{formatSize(size)}</span>
      <Button disabled={busy} onClick={() => void submit({ kind: side }, `${path} is resolved with ${side}.`, versions.workingId)}>
        Take {side}
      </Button>
    </div>
  );
  return (
    <>
      <Head path={path} back={back} />
      <div className="min-h-0 flex-1 overflow-y-auto pr-5 pb-4 pl-8">
        <p className="pb-3">
          {versions.binary ? "This is a binary file: its two versions cannot be merged line by line. Take one of them." : "This file is too large to be shown here. Take one of its versions, or merge it in another program."}
        </p>
        <div className="max-w-[640px] space-y-2">
          {take("ours", versions.oursSize as number, versions.oursLabel)}
          {take("theirs", versions.theirsSize as number, versions.theirsLabel)}
        </div>
      </div>
      <Foot problem={problem}>
        <Button disabled={busy} onClick={() => void submit({ kind: "on_disk" }, `${path} is resolved.`, versions.workingId)}>
          Use the file as it is on disk
        </Button>
        <span className="text-fg-muted">For a version that you merged in another program.</span>
      </Foot>
    </>
  );
}

/** Height of the names that stay above the columns, with some air. */
const HEADS = 48;

const hasWork = (draft: ConflictDraft): boolean => draft.resolutions.size > 0 || draft.manual !== null;

type Question = { about: "markers" | "newer"; resolution: ConflictResolution } | { about: "typed" };

function TextFile({ repositoryId, path, versions, inProgress, busy, back, problem, submit }: PartProps & { repositoryId: number; inProgress: InProgress }) {
  const { ours, theirs, workingId, working } = versions;
  const stored: ConflictDraft | undefined = useUi((state) => state.conflictDrafts[repositoryId]?.[path]);
  const setDraft = useUi((state) => state.setConflictDraft);
  const fresh: ConflictDraft = useMemo(() => ({ workingId, working, resolutions: new Map(), manual: null }), [workingId, working]);
  /** The same choices for a conflict that was opened again: only Git's names for the sides are different. */
  const carried: ConflictDraft | null = useMemo(() => {
    if (stored === undefined || stored.workingId === workingId) return null;
    const sides = { ours, theirs };
    const now: Segment[] = parseConflicts(working, sides);
    return conflictCount(now) > 0 && sameConflicts(parseConflicts(stored.working, sides), now) ? { ...stored, workingId, working } : null;
  }, [stored, workingId, working, ours, theirs]);
  // Choices belong to the text they were made for. When the file changes on disk they are kept until the person decides.
  const outdated: boolean = stored !== undefined && stored.workingId !== workingId && carried === null && hasWork(stored);
  const draft: ConflictDraft = carried ?? (stored !== undefined && (outdated || stored.workingId === workingId) ? stored : fresh);
  const latest = useRef(draft);
  latest.current = draft;
  const change = useCallback((patch: Partial<ConflictDraft>): void => setDraft(repositoryId, path, { ...latest.current, ...patch }), [setDraft, repositoryId, path]);

  const segments: Segment[] = useMemo(() => parseConflicts(draft.working, { ours, theirs }), [draft.working, ours, theirs]);
  const conflicts: ConflictSegment[] = useMemo(() => segments.filter((segment) => segment.kind === "conflict"), [segments]);
  const usual = useMemo(() => lineEnding(draft.working), [draft.working]);
  const assembled: string = useMemo(() => assemble(segments, draft.resolutions, { ours, theirs }), [segments, draft.resolutions, ours, theirs]);

  const blocks: number = conflicts.length;
  const left: number = draft.manual === null ? blocks - draft.resolutions.size : 0;
  const shown: string = draft.manual?.text ?? assembled;
  const markersLeft: boolean = useMemo(() => hasConflictMarkers(shown), [shown]);
  const ready: boolean = !markersLeft;

  const [view, setView] = useState<View>(blocks > 0 && draft.manual === null ? "blocks" : "result");
  // The conflicts can disappear below: the file was fixed in another program.
  const current: View = view === "blocks" && blocks === 0 ? "result" : view;
  const views: readonly SegmentOption<View>[] = useMemo(
    () => [...(blocks > 0 ? [{ value: "blocks", label: "Conflicts" } as const] : []), { value: "result", label: "Result" }, { value: "versions", label: "Versions" }],
    [blocks],
  );
  const [question, setQuestion] = useState<Question | null>(null);
  const ask = (next: ConflictResolution): void => void submit(next, `${path} is resolved.`, workingId).then(() => setQuestion(null));

  const markResolved = (): void => {
    const untouched: boolean = !outdated && draft.manual === null && blocks === 0;
    const resolution: ConflictResolution = untouched
      ? { kind: "on_disk" }
      : { kind: "text", content: draft.manual === null ? assembled : restoreLineEndings(draft.manual.text, draft.manual.from), encoding: versions.encoding };
    if (outdated) setQuestion({ about: "newer", resolution });
    else if (markersLeft) setQuestion({ about: "markers", resolution });
    else ask(resolution);
  };

  const choose = useCallback(
    (index: number, choice: Choice): void => {
      const { resolutions } = latest.current;
      // "Edit" starts from what the block resolves to now.
      const from: string = choice === "custom" ? resolveBlock(conflicts[index] as ConflictSegment, resolutions.get(index) ?? { choice: "both" }, usual) : "";
      const next: BlockResolution = choice === "custom" ? { choice, typed: { text: plainBreaks(from), from } } : { choice };
      change({ resolutions: new Map(resolutions).set(index, next) });
    },
    [conflicts, usual, change],
  );
  const editBlock = useCallback(
    (index: number, text: string): void => {
      const { resolutions } = latest.current;
      const resolution: BlockResolution | undefined = resolutions.get(index);
      if (resolution?.choice === "custom") change({ resolutions: new Map(resolutions).set(index, { choice: "custom", typed: { ...resolution.typed, text } }) });
    },
    [change],
  );

  const scroller = useRef<HTMLDivElement>(null);
  const lastShown = useRef<HTMLElement | null>(null);
  /** The next open conflict below what is on the screen, or the first one. */
  const goToNext = (focus: boolean): void => {
    const frame: HTMLElement | null = scroller.current;
    if (frame === null) return;
    const distance = (block: HTMLElement): number => block.getBoundingClientRect().top - frame.getBoundingClientRect().top - HEADS;
    const open: HTMLElement[] = [...frame.querySelectorAll<HTMLElement>("[data-unresolved]")];
    const below: HTMLElement[] = open.filter((block) => distance(block) > 8);
    // At the end of the file nothing moves any more: go on from the one that was shown last.
    const atEnd: boolean = frame.scrollTop + frame.clientHeight >= frame.scrollHeight - 1;
    const next: HTMLElement | undefined = below[atEnd && lastShown.current !== null ? below.indexOf(lastShown.current) + 1 : 0] ?? open[0];
    if (next === undefined) return;
    lastShown.current = next;
    // `scrollIntoView` would also move the history that this view stands in.
    frame.scrollTop += distance(next);
    if (focus) next.querySelector<HTMLElement>('[role="radio"]')?.focus({ preventScroll: true });
  };
  // Work that was left goes on where it stopped.
  useEffect(() => {
    if (draft.resolutions.size > 0 && left > 0) goToNext(false);
  }, []);

  const language: Language | null = languageOf(path);
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
        event.preventDefault();
        event.stopPropagation();
        if (ready && !busy) markResolved();
      }}
    >
      <Head path={path} back={back}>
        <SegmentedControl label="Conflict view" options={views} value={current} onChange={setView} />
      </Head>
      {(inProgress === "rebasing" || versions.encoding === "bytes" || outdated) && (
        <div className="shrink-0 space-y-1 pr-5 pb-2 pl-8">
          {inProgress === "rebasing" && <p className="text-fg-secondary">In a rebase, ours is the branch you rebase onto, and theirs is your own commit.</p>}
          {versions.encoding === "bytes" && <p className="text-fg-secondary">This file is not UTF-8. It is shown as Western text; what you do not edit stays as it is.</p>}
          {outdated && (
            <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-warning">
              <p>The file changed on disk after you began. This is still the earlier version, with your choices.</p>
              <Button onClick={() => setDraft(repositoryId, path, fresh)}>Start again with the file on disk</Button>
            </div>
          )}
        </div>
      )}

      {current === "blocks" && (
        <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto pb-4 pl-4">
          <div className="sticky top-0 z-10 bg-canvas pl-[34px]">
            <SideHeads sides={headsOf(versions, conflicts.some((segment) => segment.base !== null))} />
          </div>
          {draft.manual === null ? (
            <ConflictBlocks segments={segments} resolutions={draft.resolutions} language={language} onChoose={choose} onEdit={editBlock} />
          ) : (
            <div className="pt-2 pl-[34px]">
              <p>You changed the result by hand, so the choices here no longer count.</p>
              <Button className="mt-3" onClick={() => setQuestion({ about: "typed" })}>
                Go back to the choices…
              </Button>
            </div>
          )}
        </div>
      )}
      {current === "result" && (
        <div className="flex min-h-0 flex-1 flex-col pr-5 pb-3 pl-8">
          <p className="pb-2 text-fg-secondary">
            {blocks === 0
              ? "There is nothing to choose here. Edit the file, or mark it resolved as it is."
              : draft.manual !== null
                ? "Changed by hand. This is what the file will be."
                : "This is what the file will be. Type here to change it by hand."}
          </p>
          <textarea
            aria-label="Resolved file content"
            value={plainBreaks(shown)}
            onChange={(event) => change({ manual: { text: event.target.value, from: draft.manual?.from ?? assembled } })}
            spellCheck={false}
            className={`rg-code block min-h-0 w-full flex-1 resize-none px-3 py-2 whitespace-pre text-fg ${FIELD}`}
          />
        </div>
      )}
      {current === "versions" && <Versions versions={versions} language={language} />}

      <Foot problem={problem}>
        <Button variant="primary" disabled={!ready || busy} onClick={markResolved}>
          Mark resolved
        </Button>
        {left > 0 ? (
          <>
            <span className="rg-figures text-fg-secondary">{left === blocks ? (blocks === 1 ? "Choose what to keep." : `${blocks} conflicts to resolve.`) : `${left} of ${blocks} conflicts left.`}</span>
            {current === "blocks" && blocks > 1 && (
              <Button variant="text" onClick={() => goToNext(true)}>
                <ArrowDown aria-hidden className="size-4" /> Next one
              </Button>
            )}
          </>
        ) : (
          markersLeft && <span className="text-fg-secondary">There are still conflict markers in the text.</span>
        )}
        {markersLeft && current === "result" && (
          <Button variant="text" disabled={busy} onClick={markResolved}>
            Keep the markers…
          </Button>
        )}
        <span className="ml-auto flex flex-wrap gap-1">
          {(["ours", "theirs"] as const).map((side) => (
            <Button key={side} variant="text" disabled={busy} onClick={() => void submit({ kind: side }, `${path} is resolved with ${side}.`, workingId)}>
              Take {side} for the whole file
            </Button>
          ))}
        </span>
      </Foot>

      {question?.about === "typed" && (
        <ConfirmDialog
          title="Drop what you typed?"
          confirmLabel="Drop it"
          destructive
          onCancel={() => setQuestion(null)}
          onConfirm={() => {
            change({ manual: null });
            setQuestion(null);
          }}
        >
          <p>The result is put together from your choices again. What you typed into it is lost.</p>
        </ConfirmDialog>
      )}
      {question !== null && question.about !== "typed" && (
        <ConfirmDialog
          title={question.about === "markers" ? "The result still contains conflict markers" : "Replace the newer file on disk?"}
          confirmLabel={question.about === "markers" ? "Mark resolved anyway" : "Replace it"}
          destructive
          busy={busy}
          onCancel={() => setQuestion(null)}
          onConfirm={() => ask(question.resolution)}
        >
          {question.about === "markers" ? (
            <p>Git takes the file as it is written, and the markers will be committed. Do this only when they belong into the file.</p>
          ) : (
            <p>
              Another program saved {path} after you began here. Your result replaces that version, and Git has no copy of it.
              {markersLeft ? " Your result also still contains conflict markers." : ""}
            </p>
          )}
        </ConfirmDialog>
      )}
    </div>
  );
}

const headsOf = (versions: ConflictVersions, withBase: boolean): Array<{ side: SideName; label: string }> => [
  { side: "ours", label: versions.oursLabel },
  ...(withBase ? [{ side: "base", label: "the last version both had" } as const] : []),
  { side: "theirs", label: versions.theirsLabel },
];

/** What each side did to the whole file, also where Git could merge it by itself. */
function Versions({ versions, language }: { versions: ConflictVersions; language: Language | null }) {
  const { base } = versions;
  const { parts, columns } = useMemo((): { parts: SidePart[]; columns: SideColumn[] } => {
    const ours: string[] = linesOf(versions.ours ?? "");
    const theirs: string[] = linesOf(versions.theirs ?? "");
    if (base === null) {
      return {
        parts: foldSame(alignTexts(ours, [theirs]), CONTEXT_LINES),
        columns: [
          { side: "ours", cell: 0, lines: ours },
          { side: "theirs", cell: 1, lines: theirs },
        ],
      };
    }
    const before: string[] = linesOf(base);
    return {
      parts: foldSame(alignTexts(before, [ours, theirs]), CONTEXT_LINES),
      columns: [
        { side: "ours", cell: 1, lines: ours },
        { side: "base", cell: 0, lines: before },
        { side: "theirs", cell: 2, lines: theirs },
      ],
    };
  }, [versions.ours, versions.theirs, base]);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-4 pl-8">
      <div className="sticky top-0 z-10 bg-canvas">
        <SideHeads sides={headsOf(versions, base !== null)} />
      </div>
      {base === null && <p className="pb-2 text-fg-secondary">Both sides added this file, so there is no earlier version.</p>}
      <SideRows parts={parts} columns={columns} language={language} numbers />
    </div>
  );
}
