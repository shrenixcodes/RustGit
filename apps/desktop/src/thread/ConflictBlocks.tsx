import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Check } from "lucide-react";
import { FIELD } from "../components/Input";
import { SegmentedControl, type SegmentOption } from "../components/SegmentedControl";
import type { Language } from "../features/changes/highlight";
import { CONTEXT_LINES, buildSideComparison, linesOf, type SideRow } from "./conflictLines";
import type { BlockResolution, Choice, ConflictSegment, Segment } from "./conflicts";
import { FoldButton, SideRows, type SideColumn } from "./SideLines";

const CHOICES: readonly SegmentOption<Choice>[] = [
  { value: "ours", label: "Ours" },
  { value: "theirs", label: "Theirs" },
  { value: "both", label: "Both" },
  { value: "both-reversed", label: "Both, theirs first" },
  { value: "custom", label: "Edit" },
];
/** How a choice is read out: "Conflict 1, resolved with both sides". */
const SPOKEN: Record<Choice, string> = {
  ours: "resolved with ours",
  theirs: "resolved with theirs",
  both: "resolved with both, ours first",
  "both-reversed": "resolved with both, theirs first",
  custom: "resolved by hand",
};
const MORE_LINES = 600;

interface ConflictBlocksProps {
  segments: readonly Segment[];
  resolutions: ReadonlyMap<number, BlockResolution>;
  language: Language | null;
  /** Incremented when the draft resets so expanded unchanged regions fold back down. */
  resetKey?: number;
  onChoose: (index: number, choice: Choice) => void;
  onEdit: (index: number, text: string) => void;
}

/** The file from top to bottom, with a choice at every conflict. */
export function ConflictBlocks({ segments, resolutions, language, resetKey = 0, onChoose, onEdit }: ConflictBlocksProps) {
  const count: number = segments.filter((segment) => segment.kind === "conflict").length;
  const hasBase: boolean = segments.some((segment) => segment.kind === "conflict" && segment.base !== null);
  let conflict = -1;
  let line = 1;
  // The line is drawn down to the first conflict that is still open.
  let open = false;
  return segments.map((segment, position) => {
    const start: number = line;
    line += linesOf(segment.kind === "text" ? segment.text : segment.source).length;
    if (segment.kind === "text") {
      return <Unchanged key={`text ${position} ${resetKey}`} text={segment.text} language={language} leading={position > 0} trailing={position < segments.length - 1} open={open} />;
    }
    conflict += 1;
    const resolution: BlockResolution | undefined = resolutions.get(conflict);
    open ||= resolution === undefined;
    return (
      <Block
        key={`conflict ${conflict}`}
        index={conflict}
        count={count}
        line={start}
        segment={segment}
        hasBase={hasBase}
        resolution={resolution}
        language={language}
        open={open}
        onChoose={onChoose}
        onEdit={onEdit}
      />
    );
  });
}

interface BlockProps {
  index: number;
  count: number;
  /** Where it begins in the file on disk. */
  line: number;
  segment: ConflictSegment;
  hasBase: boolean;
  resolution: BlockResolution | undefined;
  language: Language | null;
  open: boolean;
  onChoose: (index: number, choice: Choice) => void;
  onEdit: (index: number, text: string) => void;
}

const Block = memo(function Block({ index, count, line, segment, hasBase, resolution, language, open, onChoose, onEdit }: BlockProps) {
  const comparison = useMemo(() => buildSideComparison(segment, { fold: false }), [segment]);
  const choice: Choice | undefined = resolution?.choice;
  const columns: SideColumn[] = useMemo(() => {
    const isFaded = (side: "ours" | "theirs" | "base"): boolean =>
      side === "base" ? choice !== undefined : choice === "custom" || (choice !== undefined && choice !== side && choice !== "both" && choice !== "both-reversed");
    const mapped: SideColumn[] = comparison.columns.map((column) => ({ ...column, faded: isFaded(column.side) }));
    if (segment.base === null && hasBase) {
      return [mapped[0] as SideColumn, { side: "base", cell: null, lines: [] }, mapped[1] as SideColumn];
    }
    return mapped;
  }, [comparison.columns, segment.base, hasBase, choice]);
  // A click on "Edit" is followed by typing; with the arrow keys one only passes it.
  const pressed = useRef<boolean>(false);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (pressed.current) field.current?.focus();
    pressed.current = false;
  }, [choice]);
  return (
    <section
      aria-label={`Conflict ${index + 1}, ${choice === undefined ? "not resolved" : SPOKEN[choice]}`}
      data-conflict={index}
      data-unresolved={choice === undefined || undefined}
      data-open={open || undefined}
      className="rg-track pt-3 pb-4"
    >
      <span
        aria-hidden
        className={`absolute top-[18px] left-[7px] flex size-[18px] items-center justify-center rounded-full ${choice === undefined ? "border-[3px] border-warning bg-canvas" : "bg-tick text-tick-contrast"}`}
      >
        {choice !== undefined && <Check strokeWidth={3.5} className="rg-check-anim size-3" />}
      </span>
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <h3 className="rg-heading">
          Conflict {index + 1}
          {count > 1 && ` of ${count}`}
        </h3>
        <span className="rg-figures text-fg-muted">Line {line.toLocaleString("en")}</span>
        <span className="ml-auto" onClickCapture={() => void (pressed.current = true)}>
          <SegmentedControl
            label={`Resolution for conflict ${index + 1}`}
            options={CHOICES}
            value={choice}
            onChange={(next: Choice) => {
              // Re-clicking the already selected choice will not re-run the choice effect.
              if (next === choice) pressed.current = false;
              onChoose(index, next);
            }}
          />
        </span>
      </div>
      <SideRows parts={comparison.parts} columns={columns} language={language} numbers={false} />
      {resolution?.choice === "custom" && (
        <textarea
          ref={field}
          aria-label={`Edited text for conflict ${index + 1}`}
          value={resolution.typed.text}
          onChange={(event) => onEdit(index, event.target.value)}
          spellCheck={false}
          rows={Math.min(14, Math.max(3, resolution.typed.text.split("\n").length + 1))}
          className={`rg-code mt-2 block w-full resize-y px-3 py-2 text-fg ${FIELD}`}
        />
      )}
    </section>
  );
});

interface UnchangedProps {
  text: string;
  language: Language | null;
  /** Whether something comes before it, and after it. */
  leading: boolean;
  trailing: boolean;
  open: boolean;
}

/** Text between conflicts: a few lines on each side, the rest folded. */
const Unchanged = memo(function Unchanged({ text, language, leading, trailing, open }: UnchangedProps) {
  const [shown, setShown] = useState<number>(0);
  const lines: string[] = useMemo(() => linesOf(text), [text]);
  const top: number = leading ? CONTEXT_LINES : 0;
  const bottom: number = trailing ? CONTEXT_LINES : 0;
  const whole: boolean = lines.length - top - bottom <= 1 || shown >= lines.length - top - bottom;
  const row = (index: number): SideRow => ({ same: true, cells: [{ number: index + 1, text: lines[index] as string, changed: false, words: null }] });
  const range = (from: number, to: number) => (
    <SideRows parts={[{ kind: "shown", rows: Array.from({ length: Math.max(0, to - from) }, (_, index) => row(from + index)) }]} columns={[{ side: "base", cell: 0, lines }]} language={language} numbers={false} all />
  );
  return (
    <div data-open={open || undefined} className="rg-track">
      {whole ? (
        range(0, lines.length)
      ) : (
        <>
          {range(0, top + shown)}
          <FoldButton count={lines.length - top - bottom - shown} onClick={() => setShown(shown + MORE_LINES)} />
          {range(lines.length - bottom, lines.length)}
        </>
      )}
    </div>
  );
});
