import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown } from "lucide-react";
import { Button } from "../components/Button";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { FIELD } from "../components/Input";
import { SegmentedControl, type SegmentOption } from "../components/SegmentedControl";
import { languageOf, type Language } from "../features/changes/highlight";
import type { ConflictResolution, InProgress } from "../services/types";
import { ConflictBlocks } from "./ConflictBlocks";
import { Foot, Head, type ConflictPartProps } from "./ConflictResolver";
import { ConflictVersionsView, headsOf } from "./ConflictVersions";
import { plainBreaks, restoreLineEndings } from "./conflicts";
import { SideHeads } from "./SideLines";
import { useConflictDraft } from "./useConflictDraft";

type View = "blocks" | "result" | "versions";
type Question = { about: "markers" | "newer"; resolution: ConflictResolution } | { about: "typed" };

/** Fallback height before the sticky column header has been measured (e.g. jsdom). */
const FALLBACK_HEADS = 48;

export function ConflictTextFile({ repositoryId, path, versions, inProgress, busy, back, problem, submit }: ConflictPartProps & { repositoryId: number; inProgress: InProgress }) {
  const { workingId } = versions;
  const { draft, outdated, segments, conflicts, assembled, blocks, left, shown, markersLeft, ready, resetRevision, change, choose, editBlock, resetDraft } = useConflictDraft(
    repositoryId,
    path,
    versions,
  );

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

  const scroller = useRef<HTMLDivElement>(null);
  const headsRef = useRef<HTMLDivElement>(null);
  const lastShown = useRef<HTMLElement | null>(null);
  /** The next open conflict below what is on the screen, or the first one. */
  const goToNext = (focus: boolean): void => {
    const frame: HTMLElement | null = scroller.current;
    if (frame === null) return;
    const headsHeight: number = headsRef.current?.offsetHeight || FALLBACK_HEADS;
    const distance = (block: HTMLElement): number => block.getBoundingClientRect().top - frame.getBoundingClientRect().top - headsHeight;
    const open: HTMLElement[] = [...frame.querySelectorAll<HTMLElement>("[data-unresolved]")];
    const below: HTMLElement[] = open.filter((block) => distance(block) > 8);
    // Allow 2px slack for fractional DPR scroll rounding at the bottom of the file.
    const atEnd: boolean = frame.scrollTop + frame.clientHeight >= frame.scrollHeight - 2;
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
              <Button onClick={resetDraft}>Start again with the file on disk</Button>
            </div>
          )}
        </div>
      )}

      {current === "blocks" && (
        <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto pb-4 pl-4">
          <div ref={headsRef} className="sticky top-0 z-10 bg-canvas pl-[34px]">
            <SideHeads sides={headsOf(versions, conflicts.some((segment) => segment.base !== null))} />
          </div>
          {draft.manual === null ? (
            <ConflictBlocks segments={segments} resolutions={draft.resolutions} language={language} resetKey={resetRevision} onChoose={choose} onEdit={editBlock} />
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
      {current === "versions" && <ConflictVersionsView versions={versions} language={language} />}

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
