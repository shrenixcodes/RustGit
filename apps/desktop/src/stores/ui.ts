import { create } from "zustand";
import type { IpcError } from "../services/ipc";
import type { ConflictDraft } from "../thread/conflicts";
import { EMPTY_DRAFT, forgetDraftPath, readDraft, writeDraft, type CommitDraft } from "./drafts";
import type { Zoom } from "./preferences";
import { useWorkspace } from "./workspace";

export { EMPTY_DRAFT, type CommitDraft } from "./drafts";

/** The pages that open over the thread. */
export type Sheet = "settings" | "repositories" | "remotes" | "stashes" | "worktrees" | "shortcuts" | "compare" | null;

/** The two lists under the names in the top bar. */
export type Switcher = "repository" | "branch" | null;

/** Dialogs that bring a new repository into the list. */
type RepositoryForm = "create" | "clone" | null;

/** A repository or folder that could not be opened. */
export interface OpenFailure {
  /** The one of the list that was meant; null for a folder that is not in it. */
  repositoryId: number | null;
  /** The folder that was meant; null when it is known by its number. */
  path: string | null;
  title: string;
  error: IpcError;
}

/** When a day begins and ends, in Unix seconds. */
export interface DayBounds {
  start: number;
  end: number;
}

/** Transient UI state that is not persisted. */
interface UiState {
  switcher: Switcher;
  form: RepositoryForm;
  /** A folder that is already there and becomes a repository. */
  formFolder: string | null;
  paletteOpen: boolean;
  sheet: Sheet;
  /** Thread search text (message, author or commit id). */
  search: string;
  /** The display has a field to type a search into; as long as something is typed it stays. */
  searchOpen: boolean;
  /** Bumped to move keyboard focus to the search field. */
  searchFocusRequest: number;
  /** The next commit is to be written now, or the last one to be amended; `at` grows with every request. */
  commitRequest: { at: number; amend: boolean };
  /** How often the key for the commit was pressed. */
  commitPress: number;
  /** Shown in the list of repositories until something else is opened. */
  openFailure: OpenFailure | null;
  /** Unsent commit messages per repository; also stored, see stores/drafts.ts. */
  commitDrafts: Record<number, CommitDraft>;
  /** Unfinished conflict resolutions per repository and path, kept while the app runs. */
  conflictDrafts: Record<number, Record<string, ConflictDraft>>;
  /** Diff layout shared by the loose end and read-only diff views. */
  reviewLayout: "unified" | "split";
  reviewIgnoreWhitespace: boolean;
  setReviewLayout: (layout: "unified" | "split") => void;
  setReviewIgnoreWhitespace: (ignore: boolean) => void;
  /** Revisions shown in the compare sheet. */
  compare: { base: string; head: string } | null;
  setCompare: (compare: { base: string; head: string } | null) => void;
  /** Opens the compare sheet on two revisions. */
  openCompare: (base: string, head: string) => void;
  /** A commit to open in the history or on the map, wherever it is. */
  reveal: { oid: string; on: Zoom; day?: DayBounds } | null;
  /** Leaves whatever is open for a commit. */
  revealCommit: (oid: string, on?: Zoom) => void;
  /** Goes to the commits of a day in the history, `oid` being the first of them. */
  revealDay: (oid: string, day: DayBounds) => void;
  /** Opens one of the two lists, and leaves whatever covers them. */
  setSwitcher: (switcher: Switcher) => void;
  setForm: (form: RepositoryForm, folder?: string) => void;
  setPaletteOpen: (open: boolean) => void;
  setSheet: (sheet: Sheet) => void;
  setSearch: (search: string) => void;
  /** Ends the search. */
  closeSearch: () => void;
  requestSearchFocus: () => void;
  requestCommitFocus: (amend?: boolean) => void;
  /** Commits when everything is there for it, otherwise shows what is missing. */
  pressCommit: () => void;
  setOpenFailure: (failure: OpenFailure | null) => void;
  /** Reads the stored draft of a repository that was opened. */
  loadCommitDraft: (repositoryId: number, path: string) => void;
  setCommitDraft: (repositoryId: number, draft: CommitDraft) => void;
  /** Merges into the current draft (never a stale copy from a render). */
  updateCommitDraft: (repositoryId: number, patch: Partial<CommitDraft>) => void;
  setConflictDraft: (repositoryId: number, path: string, draft: ConflictDraft) => void;
  /** Forgets the drafts of files that are not conflicted any more. */
  keepConflictDrafts: (repositoryId: number, conflicted: readonly string[]) => void;
  /** For a repository that left the list. Its commit message stays stored under its path. */
  forgetDrafts: (repositoryId: number) => void;
}

export const useUi = create<UiState>()((set, get) => ({
  switcher: null,
  form: null,
  formFolder: null,
  paletteOpen: false,
  sheet: null,
  search: "",
  searchOpen: false,
  searchFocusRequest: 0,
  commitRequest: { at: 0, amend: false },
  commitPress: 0,
  openFailure: null,
  commitDrafts: {},
  conflictDrafts: {},
  reviewLayout: "unified",
  reviewIgnoreWhitespace: false,
  setReviewLayout: (reviewLayout) => set({ reviewLayout }),
  setReviewIgnoreWhitespace: (reviewIgnoreWhitespace) => set({ reviewIgnoreWhitespace }),
  compare: null,
  setCompare: (compare) => set({ compare }),
  openCompare: (base: string, head: string) => set({ compare: { base, head }, sheet: "compare" }),
  reveal: null,
  revealCommit: (oid: string, on: Zoom = "thread") => set({ reveal: { oid, on }, search: "", searchOpen: false, sheet: null, paletteOpen: false }),
  revealDay: (oid: string, day: DayBounds) => set({ reveal: { oid, on: "thread", day }, search: "", searchOpen: false, sheet: null, paletteOpen: false }),
  setSwitcher: (switcher: Switcher) => set(switcher === null ? { switcher } : { switcher, sheet: null, paletteOpen: false }),
  setForm: (form: RepositoryForm, folder?: string) => set({ form, formFolder: folder ?? null, switcher: null }),
  setPaletteOpen: (paletteOpen: boolean) => set({ paletteOpen, switcher: null }),
  setSheet: (sheet: Sheet) => set({ sheet, switcher: null, paletteOpen: false }),
  setSearch: (search: string) => set({ search }),
  closeSearch: () => set({ search: "", searchOpen: false }),
  requestSearchFocus: () => set((state) => ({ searchFocusRequest: state.searchFocusRequest + 1, searchOpen: true, sheet: null })),
  requestCommitFocus: (amend = false) => set((state) => ({ commitRequest: { at: state.commitRequest.at + 1, amend }, sheet: null })),
  pressCommit: () => set((state) => ({ commitPress: state.commitPress + 1, sheet: null })),
  setOpenFailure: (openFailure) => set({ openFailure }),
  loadCommitDraft: (repositoryId: number, path: string) => {
    const stored: CommitDraft = readDraft(repositoryId, path);
    set((state) =>
      state.commitDrafts[repositoryId] === undefined
        ? { commitDrafts: { ...state.commitDrafts, [repositoryId]: stored } }
        : state,
    );
  },
  setCommitDraft: (repositoryId: number, draft: CommitDraft) => {
    writeDraft(repositoryId, draft);
    set((state) => ({ commitDrafts: { ...state.commitDrafts, [repositoryId]: draft } }));
  },
  updateCommitDraft: (repositoryId: number, patch: Partial<CommitDraft>) => {
    const draft: CommitDraft = { ...(get().commitDrafts[repositoryId] ?? EMPTY_DRAFT), ...patch };
    writeDraft(repositoryId, draft);
    set((state) => ({ commitDrafts: { ...state.commitDrafts, [repositoryId]: draft } }));
  },
  setConflictDraft: (repositoryId: number, path: string, draft: ConflictDraft) =>
    set((state) => ({
      conflictDrafts: { ...state.conflictDrafts, [repositoryId]: { ...state.conflictDrafts[repositoryId], [path]: draft } },
    })),
  keepConflictDrafts: (repositoryId: number, conflicted: readonly string[]) =>
    set((state) => {
      const drafts: Record<string, ConflictDraft> = state.conflictDrafts[repositoryId] ?? {};
      const kept: Array<[string, ConflictDraft]> = Object.entries(drafts).filter(([path]) => conflicted.includes(path));
      if (kept.length === Object.keys(drafts).length) return state;
      return { conflictDrafts: { ...state.conflictDrafts, [repositoryId]: Object.fromEntries(kept) } };
    }),
  forgetDrafts: (repositoryId: number) => {
    forgetDraftPath(repositoryId);
    set((state) => {
      const { [repositoryId]: _message, ...commitDrafts } = state.commitDrafts;
      const { [repositoryId]: _resolutions, ...conflictDrafts } = state.conflictDrafts;
      return { commitDrafts, conflictDrafts };
    });
  },
}));

// What was asked of one repository means nothing in the next one.
useWorkspace.subscribe((now, before) => {
  if (now.activeRepositoryId !== before.activeRepositoryId) useUi.setState({ search: "", searchOpen: false, compare: null, reveal: null, switcher: null, openFailure: null });
});
