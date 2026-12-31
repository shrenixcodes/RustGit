/**
 * Conflict markers as Git writes them (merge, diff3 and zdiff3 styles):
 *
 *   <<<<<<< ours-label
 *   ours lines
 *   ||||||| base-label        (diff3 / zdiff3 only)
 *   base lines
 *   =======
 *   theirs lines
 *   >>>>>>> theirs-label
 *
 * Text is kept with its own line endings, so a resolved file keeps CRLF or LF
 * exactly as Git wrote it. The markers are seven characters long unless the
 * `conflict-marker-size` attribute says otherwise; longer ones are read too.
 */

export type Segment =
  | { kind: "text"; text: string }
  | {
      kind: "conflict";
      ours: string;
      base: string | null;
      theirs: string;
      oursLabel: string;
      baseLabel: string | null;
      theirsLabel: string;
      /** The whole block as it is in the file, markers included. */
      source: string;
    };

export type ConflictSegment = Extract<Segment, { kind: "conflict" }>;

export type Choice = "ours" | "theirs" | "both" | "both-reversed" | "custom";

/** Text typed into a field. Fields give every line break back as "\n", so `from` keeps what the lines ended with. */
export interface TypedText {
  text: string;
  from: string;
}

export type BlockResolution = { choice: Exclude<Choice, "custom"> } | { choice: "custom"; typed: TypedText };

/** Unfinished work on one conflicted file. */
export interface ConflictDraft {
  /** The file on disk that the choices were made for. */
  workingId: string;
  working: string;
  resolutions: ReadonlyMap<number, BlockResolution>;
  /** The whole result edited by hand; null while it is put together from the choices. */
  manual: TypedText | null;
}

/** The complete text of each side; null when it is not known. */
export interface Sides {
  ours: string | null;
  theirs: string | null;
}

const UNKNOWN_SIDES: Sides = { ours: null, theirs: null };
const MARKER_SIZE = 7;

/** Splits text into lines, each keeping its line ending. */
function lines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

const withoutEnding = (line: string): string => line.replace(/\r?\n$/, "");
/** Text as a text field holds it. */
export const plainBreaks = (text: string): string => text.replace(/\r\n?/g, "\n");
const comparable = plainBreaks;

/** The label of a marker line of exactly `size` characters, or null for any other line. */
function marker(line: string, character: string, size: number): string | null {
  const prefix: string = character.repeat(size);
  if (!line.startsWith(prefix)) return null;
  const rest: string = withoutEnding(line.slice(size));
  return rest === "" || rest.startsWith(" ") ? rest.trim() : null;
}

/** Length of the run of `character` at the start of a marker line; 0 when the line is no marker. */
function markerSize(line: string, character: string): number {
  let size = 0;
  while (line[size] === character) size += 1;
  return size >= MARKER_SIZE && marker(line, character, size) !== null ? size : 0;
}

interface Block {
  segment: ConflictSegment;
  /** Index of the first line after the block. */
  next: number;
}

/**
 * Reads the block that opens at `start`. A line of equals signs can also be
 * text, most often the underline of a heading. When there are several, the
 * separator is the one that gives parts which really occur in both sides.
 */
function readBlock(all: readonly string[], start: number, size: number, sides: Sides): Block | null {
  const bases: number[] = [];
  const separators: number[] = [];
  let end: number = start + 1;
  for (; end < all.length; end += 1) {
    const line: string = all[end] as string;
    if (withoutEnding(line) === "=".repeat(size)) separators.push(end);
    else if (marker(line, "|", size) !== null) bases.push(end);
    else if (separators.length > 0 && marker(line, ">", size) !== null) break;
    else if (marker(line, "<", size) !== null) return null;
  }
  if (end === all.length) return null;

  const text = (from: number, to: number): string => all.slice(from, to).join("");
  const label = (line: number, character: string): string => marker(all[line] as string, character, size) ?? "";
  const split = (base: number | null, separator: number): ConflictSegment => ({
    kind: "conflict",
    ours: text(start + 1, base ?? separator),
    base: base === null ? null : text(base + 1, separator),
    theirs: text(separator + 1, end),
    oursLabel: label(start, "<"),
    baseLabel: base === null ? null : label(base, "|"),
    theirsLabel: label(end, ">"),
    source: text(start, end + 1),
  });
  const diff3Candidates: ConflictSegment[] = bases.flatMap((base) => separators.filter((separator) => separator > base).map((separator) => split(base, separator)));
  const twoWayCandidates: ConflictSegment[] = separators.map((separator) => split(null, separator));
  const usual: ConflictSegment = diff3Candidates[0] ?? (twoWayCandidates[0] as ConflictSegment);
  if ((diff3Candidates.length === 0 && twoWayCandidates.length === 1) || sides.ours === null || sides.theirs === null) {
    return { segment: usual, next: end + 1 };
  }
  // Check 2-way splits first so literal "|||||||" lines inside `ours` are not misread as diff3 base markers.
  const fitting: ConflictSegment | undefined = [...twoWayCandidates, ...diff3Candidates].find(
    (candidate) => occursIn(candidate.ours, sides.ours) && occursIn(candidate.theirs, sides.theirs),
  );
  if (fitting !== undefined) return { segment: fitting, next: end + 1 };
  return separators.length === 1 ? { segment: usual, next: end + 1 } : null;
}

/** Git ends the last line of a part with a line break, also when the file has none. */
function occursIn(part: string, side: string | null): boolean {
  if (side === null) return false;
  const text: string = comparable(part);
  const whole: string = comparable(side);
  return whole.includes(text) || (text.endsWith("\n") && whole.endsWith(text.slice(0, -1)));
}

/** Takes away the line break which Git added because the markers need one. */
function withoutAddedBreak(part: string, side: string | null): string {
  const added: boolean = side !== null && part.endsWith("\n") && !side.endsWith("\n") && comparable(side).endsWith(comparable(part).slice(0, -1));
  return added ? withoutEnding(part) : part;
}

/**
 * Parses a file with conflict markers. Unfinished blocks, and blocks whose
 * separator cannot be told from their text, are left as text.
 */
export function parseConflicts(text: string, sides: Sides = UNKNOWN_SIDES): Segment[] {
  const all: string[] = lines(text);
  const segments: Segment[] = [];
  let plain = "";
  let index = 0;
  while (index < all.length) {
    const line: string = all[index] as string;
    const size: number = markerSize(line, "<");
    const block: Block | null = size === 0 ? null : readBlock(all, index, size, sides);
    if (block === null) {
      plain += line;
      index += 1;
      continue;
    }
    if (plain !== "") segments.push({ kind: "text", text: plain });
    plain = "";
    segments.push(block.segment);
    index = block.next;
  }
  if (plain !== "") segments.push({ kind: "text", text: plain });
  return segments;
}

/** Whether two readings of a file have the same conflicts in the same text. Only what Git calls the sides may differ. */
export function sameConflicts(one: readonly Segment[], other: readonly Segment[]): boolean {
  return (
    one.length === other.length &&
    one.every((segment, index) => {
      const counterpart: Segment | undefined = other[index];
      if (segment.kind === "conflict") {
        return counterpart?.kind === "conflict" && segment.ours === counterpart.ours && segment.base === counterpart.base && segment.theirs === counterpart.theirs;
      }
      return counterpart?.kind === "text" && segment.text === counterpart.text;
    })
  );
}

export function conflictCount(segments: readonly Segment[]): number {
  return segments.filter((segment) => segment.kind === "conflict").length;
}

/** The line ending that most lines of the text have. */
export function lineEnding(text: string): "\r\n" | "\n" {
  const all: number = text.split("\n").length - 1;
  const windows: number = text.split("\r\n").length - 1;
  return windows * 2 > all ? "\r\n" : "\n";
}

/**
 * Text fields give every line break back as "\n". This gives the lines that
 * were not touched their own ending again, and the others the usual one of
 * the file.
 */
export function restoreLineEndings(edited: string, original: string, usual: "\r\n" | "\n" = lineEnding(original)): string {
  const split = (text: string): Array<{ text: string; end: string }> =>
    [...text.matchAll(/([^\r\n]*)(\r\n|\n|\r|$)/g)].map((match) => ({ text: match[1] as string, end: match[2] as string }));
  const before = split(original);
  const after = split(edited);
  const shared: number = Math.min(before.length, after.length);
  let head = 0;
  while (head < shared && before[head]?.text === after[head]?.text) head += 1;
  let tail = 0;
  while (tail < shared - head && before[before.length - 1 - tail]?.text === after[after.length - 1 - tail]?.text) tail += 1;
  return after
    .map((line, index) => {
      if (line.end === "") return line.text;
      const kept = index < head ? before[index] : index >= after.length - tail ? before[before.length - (after.length - index)] : undefined;
      return line.text + (kept === undefined || kept.end === "" ? usual : kept.end);
    })
    .join("");
}

/** The text a block resolves to for a given choice. `usual` is the line ending of the file. */
export function resolveBlock(segment: ConflictSegment, resolution: BlockResolution, usual: "\r\n" | "\n"): string {
  switch (resolution.choice) {
    case "ours":
      return segment.ours;
    case "theirs":
      return segment.theirs;
    case "both":
      return joinBlocks(segment.ours, segment.theirs);
    case "both-reversed":
      return joinBlocks(segment.theirs, segment.ours);
    case "custom":
      return restoreLineEndings(resolution.typed.text, resolution.typed.from, usual);
  }
}

/** Concatenates two blocks, inserting a line break if the first lacks one. */
function joinBlocks(first: string, second: string): string {
  if (first === "" || second === "") return first + second;
  return first.endsWith("\n") ? first + second : first + lineEnding(first + second) + second;
}

/**
 * Assembles the result. Blocks without a resolution keep their markers, so
 * an unfinished result can never look resolved.
 */
export function assemble(
  segments: readonly Segment[],
  resolutions: ReadonlyMap<number, BlockResolution>,
  sides: Sides = UNKNOWN_SIDES,
): string {
  const usual: "\r\n" | "\n" = lineEnding(segments.map((segment) => (segment.kind === "text" ? segment.text : segment.source)).join(""));
  let out = "";
  let conflictIndex = 0;
  segments.forEach((segment, position) => {
    if (segment.kind === "text") {
      out += segment.text;
      return;
    }
    const resolution: BlockResolution | undefined = resolutions.get(conflictIndex);
    conflictIndex += 1;
    if (resolution === undefined) {
      out += segment.source;
      return;
    }
    if (position === segments.length - 1) {
      // Nothing follows: the file ends as the chosen side ends.
      const asInFile: ConflictSegment = {
        ...segment,
        ours: withoutAddedBreak(segment.ours, sides.ours),
        theirs: withoutAddedBreak(segment.theirs, sides.theirs),
      };
      out += resolveBlock(asInFile, resolution, usual);
      return;
    }
    // Text follows, so the block must not run into its first line.
    const chosen: string = resolveBlock(segment, resolution, usual);
    out += chosen === "" || chosen.endsWith("\n") ? chosen : chosen + usual;
  });
  return out;
}

/**
 * True when the text still contains a conflict marker: an opening, base or
 * closing line, alone or in a complete block. A line of equals signs is not
 * counted, since it is common in ordinary text.
 */
export function hasConflictMarkers(text: string): boolean {
  return lines(text).some((line) => markerSize(line, "<") > 0 || markerSize(line, "|") > 0 || markerSize(line, ">") > 0);
}
