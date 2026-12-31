import type { RepositoryEntry } from "../../services/types";
import { matchesSearchTerms } from "../search";

/** Case-insensitive match on name or path; every whitespace-separated term must match. */
export function filterRepositories(entries: readonly RepositoryEntry[], query: string): RepositoryEntry[] {
  return entries.filter((entry: RepositoryEntry) => matchesSearchTerms(query, entry.name, entry.path));
}
