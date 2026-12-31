import { memo, type ReactNode } from "react";
import { Check } from "lucide-react";
import type { ChangeKind, DiffHunk, DiffLine } from "../services/types";
import { splitPath } from "../features/changes/changeLabels";
import type { CanvasRow, LineRef, WordRange } from "../features/changes/diffModel";
import { tokensOf, type Language, type Token } from "../features/changes/highlight";

const SIGN: Record<DiffLine["kind"], string> = { context: "", add: "+", delete: "−" };
const SPOKEN: Record<DiffLine["kind"], string> = { context: "Unchanged", add: "Added", delete: "Removed" };

/** The text between two places in a line, in the colours of its language. */
export function pieces(text: string, tokens: readonly Token[], from: number, to: number): ReactNode[] {
  const out: ReactNode[] = [];
  let at: number = from;
  for (const token of tokens) {
    if (token.end <= from) continue;
    if (token.start >= to) break;
    const start: number = Math.max(token.start, from);
    const end: number = Math.min(token.end, to);
    if (start > at) out.push(text.slice(at, start));
    out.push(
      <span key={start} className={`rg-hl-${token.kind}`}>
        {text.slice(start, end)}
      </span>,
    );
    at = end;
  }
  if (at < to) out.push(text.slice(at, to));
  return out;
}

/** Renders a single line of text with syntax tokens and optional word-level diff emphasis. */
export function TokenizedLine({ text, tokens, words }: { text: string; tokens: readonly Token[]; words: WordRange | null }) {
  if (words === null || words.start === words.end) return <>{pieces(text, tokens, 0, text.length)}</>;
  return (
    <>
      {pieces(text, tokens, 0, words.start)}
      <span className="rg-line-word">{pieces(text, tokens, words.start, words.end)}</span>
      {pieces(text, tokens, words.end, text.length)}
    </>
  );
}

interface DiffTextProps {
  /** DOM id, for aria-activedescendant. */
  id?: string | undefined;
  refLine: LineRef;
  tokens: readonly Token[];
  /** Both line numbers in front of the text, or the one that belongs to this half of a split view. */
  numbers: "both" | "old" | "new";
  /** Whether the line is chosen; undefined where lines cannot be chosen. */
  chosen?: boolean | undefined;
  /** The keyboard is on this line. */
  current?: boolean;
}

/**
 * Which line numbers say something: a new file has no old lines, and nothing is left of a deleted one.
 * Passing all hunks of the file keeps pure-insertion and pure-deletion hunks aligned with modified neighbors.
 */
export const numbersOf = (hunk: DiffHunk, allHunks?: readonly DiffHunk[]): "both" | "old" | "new" => {
  if (allHunks !== undefined && allHunks.length > 0) {
    const hasOld: boolean = allHunks.some((candidate) => candidate.oldLines > 0);
    const hasNew: boolean = allHunks.some((candidate) => candidate.newLines > 0);
    if (hasOld && hasNew) return "both";
    if (!hasOld && hasNew) return "new";
    if (hasOld && !hasNew) return "old";
  }
  return hunk.oldLines === 0 ? "new" : hunk.newLines === 0 ? "old" : "both";
};

/** A line of a diff, the same wherever one is shown. What happened to it can be read from the sign and from the tint. */
export const DiffText = memo(function DiffText({ id, refLine, tokens, numbers, chosen, current = false }: DiffTextProps) {
  const { line, words } = refLine;
  const text: string = line.content;
  const spoken = chosen === undefined ? {} : { role: "treeitem", "aria-level": 3, "aria-selected": chosen, "aria-label": `${SPOKEN[line.kind]}: ${text}` };
  return (
    <div id={id} data-kind={line.kind} data-line={chosen === undefined ? undefined : refLine.lineIndex} data-current={current || undefined} className="rg-line" {...spoken}>
      {chosen === true && (
        <span aria-hidden className="absolute inset-y-0 left-0 flex w-3.5 justify-center bg-tick pt-1 text-tick-contrast">
          <Check strokeWidth={3.5} className="size-3" />
        </span>
      )}
      {numbers !== "new" && <span className="rg-line-number">{line.oldLine}</span>}
      {numbers !== "old" && <span className="rg-line-number">{line.newLine}</span>}
      <span className="rg-line-sign">{SIGN[line.kind]}</span>
      <span data-selectable className="rg-line-text">
        <TokenizedLine text={text} tokens={tokens} words={words} />
        {line.noNewlineAtEnd && <span className="ml-3 font-sans text-xs text-fg-muted select-none">no line break at the end</span>}
      </span>
    </div>
  );
});

interface DiffRowCellsProps {
  /** DOM id attached to whichever line cell is currently active. */
  id?: string | undefined;
  hunk: DiffHunk;
  row: Extract<CanvasRow, { kind: "line" | "split" }>;
  language: Language | null;
  numbers: "both" | "old" | "new";
  chosen?: ReadonlySet<number> | undefined;
  selectable?: boolean;
  currentLine?: number | null;
}

/** Shared renderer for unified and split diff code rows in both review and read-only views. */
export const DiffRowCells = memo(function DiffRowCells({ id, hunk, row, language, numbers, chosen, selectable = false, currentLine = null }: DiffRowCellsProps) {
  const cell = (ref: LineRef | null, sideNumbers: "both" | "old" | "new") =>
    ref === null ? (
      <div className="rg-line" />
    ) : (
      <DiffText
        id={currentLine === ref.lineIndex ? id : undefined}
        refLine={ref}
        tokens={tokensOf(hunk, ref.lineIndex, language)}
        numbers={sideNumbers}
        chosen={selectable && ref.line.kind !== "context" ? chosen?.has(ref.lineIndex) === true : undefined}
        current={currentLine === ref.lineIndex}
      />
    );
  if (row.kind === "line") return cell(row, numbers);
  return (
    <div className="grid grid-cols-2 divide-x divide-divider">
      {cell(row.left, "old")}
      {cell(row.right, "new")}
    </div>
  );
});

/** Where a hunk is: the lines as they are now, or as they were when nothing is left of them. */
export function hunkPlace(hunk: DiffHunk): string {
  const [start, count] = hunk.newLines > 0 ? [hunk.newStart, hunk.newLines] : [hunk.oldStart, hunk.oldLines];
  return count > 1 ? `Lines ${start}–${start + count - 1}` : `Line ${start}`;
}

/** The function or section Git names after the numbers of a hunk; often empty. */
export function hunkContext(hunk: DiffHunk): string {
  return hunk.header.replace(/^@@[^@]*@@ ?/, "").trim();
}

export function HunkTitle({ hunk }: { hunk: DiffHunk }) {
  const context: string = hunkContext(hunk);
  return (
    <>
      <span className="rg-figures shrink-0">{hunkPlace(hunk)}</span>
      {context !== "" && <span className="rg-code min-w-0 truncate">{context}</span>}
    </>
  );
}

const WORDS: Partial<Record<ChangeKind, { text: string; tone: string }>> = {
  added: { text: "new", tone: "text-success" },
  untracked: { text: "new", tone: "text-success" },
  deleted: { text: "deleted", tone: "text-danger" },
  type_changed: { text: "other type", tone: "text-info" },
};

/** A word for files that came or went; that the others changed says the diff below. */
export function ChangeWord({ kind }: { kind: ChangeKind | null }) {
  const word = kind === null ? undefined : WORDS[kind];
  return word === undefined ? null : <span className={`shrink-0 font-semibold ${word.tone}`}>{word.text}</span>;
}

/** A path with the name of the file in bold. Without enough room the beginning of the folder gives way first. */
export function FileName({ path }: { path: string }) {
  const { name, directory } = splitPath(path);
  return (
    <span className="flex min-w-0 font-mono text-[0.965em]">
      {directory !== "" && (
        <span className="min-w-0 shrink-[1000] truncate text-fg-muted" dir="rtl">
          <bdi dir="ltr">{directory}/</bdi>
        </span>
      )}
      <span data-selectable className="min-w-0 truncate font-semibold text-fg">
        {name}
        {path.endsWith("/") && "/"}
      </span>
    </span>
  );
}

/** "9 added, 3 removed"; null when there is nothing to count. */
export function countLines(added: number | null | undefined, removed: number | null | undefined): string | null {
  const parts: string[] = [];
  if ((added ?? 0) > 0) parts.push(`${(added as number).toLocaleString("en")} added`);
  if ((removed ?? 0) > 0) parts.push(`${(removed as number).toLocaleString("en")} removed`);
  return parts.length === 0 ? null : parts.join(", ");
}

/**
 * Files whose diffs are open from the start: from the top, as many as fit on
 * the screen together with the list, and always the only one. `lines` is the
 * number of changed lines, null when it is not known.
 */
export function filesThatFit(files: ReadonlyArray<{ path: string; lines: number | null }>, room: number): ReadonlySet<string> {
  if (files.length === 1) return new Set(files.map((file) => file.path));
  const open: Set<string> = new Set();
  let left: number = room;
  for (const { path, lines } of files) {
    // Unchanged lines around a change and the heading of a hunk.
    left -= lines === null ? Infinity : lines + 7;
    if (left < 0) break;
    open.add(path);
  }
  return open;
}
