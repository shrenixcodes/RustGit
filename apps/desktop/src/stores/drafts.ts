/**
 * Unsent commit messages survive a restart. They are stored by path, because
 * repository ids belong to one database while localStorage belongs to the
 * WebView profile.
 */

export interface CommitDraft {
  summary: string;
  description: string;
  /** The commit that is being replaced, or null for a new one. */
  amend: string | null;
  /** What was written before the message of that commit was filled in. */
  before: { summary: string; description: string } | null;
}

export const EMPTY_DRAFT: CommitDraft = { summary: "", description: "", amend: null, before: null };

const KEY = "rustgit.drafts";
/** Repositories whose draft may be written, by id. */
const paths: Map<number, string> = new Map();

function readAll(): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** The draft kept for the repository at `path`; from now on drafts of `repositoryId` are stored there. */
export function readDraft(repositoryId: number, path: string): CommitDraft {
  paths.set(repositoryId, path);
  const stored = (readAll()[path] ?? {}) as Partial<Record<keyof CommitDraft, unknown>>;
  return { ...EMPTY_DRAFT, summary: text(stored.summary), description: text(stored.description) };
}

export function writeDraft(repositoryId: number, draft: CommitDraft): void {
  const path: string | undefined = paths.get(repositoryId);
  if (path === undefined) return;
  // While amending, only what was written before is the user's own.
  const own = draft.amend === null ? draft : (draft.before ?? EMPTY_DRAFT);
  const all: Record<string, unknown> = readAll();
  if (own.summary === "" && own.description === "") delete all[path];
  else all[path] = { summary: own.summary, description: own.description };
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // Ignore storage quota or privacy-mode failures; the in-memory draft remains intact.
  }
}

/** Stops tracking persistence for a removed repository id without deleting its saved path entry. */
export function forgetDraftPath(repositoryId: number): void {
  paths.delete(repositoryId);
}
