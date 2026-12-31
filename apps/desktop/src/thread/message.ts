/** A line of this length had no room for one more word. */
const FULL = 60;
const ITEM = /^\s*(?:[-*+•]|\d+[.)])\s/;
/** Lines that mean something as they are: headings, quotes, tables, code, and those Git and others read ("Signed-off-by: …"). */
const OWN_LINE = /^(?:[#>|]|\s{4}|\t|[A-Z][A-Za-z]*(?:-[A-Za-z]+)+: |(?:Fixes|Closes|Refs|Link|Cc|Bug): )/;

/**
 * The text of a commit message without the line breaks that are only there
 * because a line was full. Everything that was broken on purpose stays.
 */
export function reflow(text: string): string {
  const out: string[] = [];
  /** The line before, as it was written; null when nothing may follow it. */
  let before: string | null = null;
  let code = false;
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const fence: boolean = line.trimStart().startsWith("```");
    const own: boolean = code || fence || line.trim() === "" || OWN_LINE.test(line);
    const [word = ""] = line.trimStart().split(/\s/, 1);
    if (before !== null && !own && !ITEM.test(line) && before.length + 1 + word.length > FULL) out.push(`${out.pop()} ${line.trim()}`);
    else out.push(line);
    before = own ? null : line;
    if (fence) code = !code;
  }
  return out.join("\n");
}

/** Letters that fit in a line beside the headline, roughly. */
const LINE = 56;

/** How many lines a text takes there, roughly. */
export function linesOfText(text: string): number {
  return text.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / LINE)), 0);
}

/** How large a headline can be: the longer it is, the smaller. */
export function headlineLength(summary: string): "long" | "longer" | undefined {
  return summary.length > 84 ? "longer" : summary.length > 46 ? "long" : undefined;
}
