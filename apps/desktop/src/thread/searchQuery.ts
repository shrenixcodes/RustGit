import type { LogFilters } from "../services/queries";
import { dayEnd, dayStart } from "../features/history/time";

/**
 * Search text to log filters. Words are looked for in commit messages, all of
 * them and in any order; quotation marks keep several words together. A single
 * hexadecimal word may also be a commit id. Qualifiers narrow the search:
 *
 *   author:ada          commits whose author name or email matches
 *   since:2026-01-31    on or after that day (local time)
 *   until:2026-02-28    on or before that day (local time)
 *   branch:feature/x    history of that branch, tag or commit only
 *
 * A qualifier with an unusable value (an invalid date) is an ordinary word.
 */
export function parseThreadSearch(text: string): LogFilters {
  let author: string | null = null;
  let since: number | null = null;
  let until: number | null = null;
  let revision: string | null = null;
  const words: string[] = [];

  for (const [whole, prefix = "", quoted, bare = ""] of text.matchAll(/(?:(author|since|until|branch):)?(?:"([^"]+)"|([^\s"]+))/gi)) {
    const key: string = prefix.toLowerCase();
    const value: string = (quoted ?? bare).trim();
    if (value === "") continue;
    if (key === "author") author = value;
    else if (key === "since" && day(value, false) !== null) since = day(value, false);
    else if (key === "until" && day(value, true) !== null) until = day(value, true);
    else if (key === "branch" && !value.startsWith("-")) revision = value;
    else words.push(key === "" ? value : whole);
  }

  return { revision, search: words.length === 0 && author === null ? null : { words, author }, since, until };
}

/** A `YYYY-MM-DD` value as the history date helpers read it; null if it is not a real date. */
function day(value: string, end: boolean): number | null {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? (end ? dayEnd(value) : dayStart(value)) : null;
}
