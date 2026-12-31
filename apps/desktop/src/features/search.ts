/** Case-insensitive match requiring every whitespace-separated term from `query` to appear in `fields`. */
export function matchesSearchTerms(query: string, ...fields: ReadonlyArray<string | null | undefined>): boolean {
  const terms: string[] = query
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term.length > 0);
  if (terms.length === 0) return true;
  const haystack: string = fields
    .filter((field): field is string => field != null && field !== "")
    .join("\n")
    .toLowerCase();
  return terms.every((term) => haystack.includes(term));
}
