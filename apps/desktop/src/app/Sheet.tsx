import { lazy, Suspense, useRef, type KeyboardEvent, type ReactElement } from "react";
import { CloseKey } from "../components/CloseKey";
import { useModalDialog } from "../components/useModalDialog";
import { RepositoriesView } from "../features/repositories/RepositoriesView";
import { useRepositories } from "../services/queries";
import { NoticeRegion } from "./NoticeRegion";
import { PAGE_DIALOG } from "./shortcuts";
import { KEYBOARD_HOME } from "./useKeyboardHome";
import { useUi, type Sheet as SheetKind } from "../stores/ui";
import { useWorkspace } from "../stores/workspace";

const CompareView = lazy(() => import("../features/compare/CompareView").then((m) => ({ default: m.CompareView })));
const RemotesView = lazy(() => import("../features/remotes/RemotesView").then((m) => ({ default: m.RemotesView })));
const SettingsView = lazy(() => import("../features/settings/SettingsView").then((m) => ({ default: m.SettingsView })));
const ShortcutsView = lazy(() => import("../features/settings/ShortcutsView").then((m) => ({ default: m.ShortcutsView })));
const StashesView = lazy(() => import("../features/stash/StashesView").then((m) => ({ default: m.StashesView })));
const WorktreesView = lazy(() => import("../features/worktrees/WorktreesView").then((m) => ({ default: m.WorktreesView })));

type PageId = Exclude<SheetKind, null>;

interface PageEntry {
  id: PageId;
  label: string;
  view: () => ReactElement;
}

const OF_REPOSITORY: readonly PageEntry[] = [
  { id: "stashes", label: "Stash", view: () => <StashesView /> },
  { id: "compare", label: "Compare", view: () => <CompareView /> },
  { id: "remotes", label: "Remotes", view: () => <RemotesView /> },
  { id: "worktrees", label: "Worktrees", view: () => <WorktreesView /> },
];
const OF_APP: readonly PageEntry[] = [
  { id: "repositories", label: "Repositories", view: () => <RepositoriesView /> },
  { id: "settings", label: "Settings", view: () => <SettingsView /> },
  { id: "shortcuts", label: "Shortcuts", view: () => <ShortcutsView /> },
];

/** What is not the history, laid over it: the rest of the repository, and the app itself (native modal dialog: focus trap and Escape). */
export function Sheet() {
  const sheet: SheetKind = useUi((state) => state.sheet);
  const setSheet = useUi((state) => state.setSheet);
  const paletteOpen: boolean = useUi((state) => state.paletteOpen);
  const repositoryId: number | null = useWorkspace((state) => state.activeRepositoryId);
  const repositories = useRepositories();
  const name: string | undefined = repositories.data?.find((entry) => entry.id === repositoryId)?.name;
  const dialog = useRef<HTMLDialogElement>(null);
  const activeTab = useRef<HTMLButtonElement>(null);
  /** Where the current click started: only a click that starts and ends on the backdrop closes. */
  const pressedBackdrop = useRef<boolean>(false);
  const open: boolean = sheet !== null;

  // Open and close the native dialog only when the sheet appears or goes away:
  // switching pages must not re-run the modal and backdrop enter animations.
  useModalDialog(dialog, activeTab, open);

  const page: PageEntry | undefined = [...OF_REPOSITORY, ...OF_APP].find((entry) => entry.id === sheet);
  if (page === undefined) return null;

  const onNavKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (!(event.target instanceof HTMLButtonElement)) return;
    const buttons: HTMLButtonElement[] = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button")];
    const index: number = buttons.indexOf(event.target);
    if (index < 0) return;
    let next: number | null = null;
    if (event.key === "ArrowDown") next = (index + 1) % buttons.length;
    else if (event.key === "ArrowUp") next = (index - 1 + buttons.length) % buttons.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = buttons.length - 1;
    if (next === null) return;
    event.preventDefault();
    buttons[next]?.focus();
  };

  const tabs = (label: string, pages: readonly PageEntry[]) => (
    <div role="group" aria-label={label} className="space-y-0.5">
      <p title={label} className="truncate px-3 pb-1 text-sm text-fg-muted">
        {label}
      </p>
      {pages.map(({ id, label }) => (
        <button
          key={id}
          ref={id === sheet ? activeTab : undefined}
          type="button"
          aria-current={id === sheet ? "page" : undefined}
          onClick={() => setSheet(id)}
          className={`flex h-7.5 w-full items-center rounded-lg px-3 text-left font-semibold ${id === sheet ? "rg-chosen" : "text-fg-secondary hover:bg-hover hover:text-fg"}`}
        >
          {label}
        </button>
      ))}
    </div>
  );

  return (
    <dialog
      ref={dialog}
      {...PAGE_DIALOG}
      aria-label={page.label}
      onCancel={(event) => {
        event.preventDefault();
        setSheet(null);
      }}
      // The dialog's own box is covered by its content, so a target of the
      // dialog itself means the backdrop.
      onPointerDown={(event) => {
        pressedBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (pressedBackdrop.current && event.target === event.currentTarget) setSheet(null);
        pressedBackdrop.current = false;
      }}
      className="m-auto h-[min(820px,calc(100vh-40px))] w-[min(1120px,calc(100vw-40px))] overflow-hidden rounded-2xl border border-border bg-canvas p-0 text-base text-fg shadow-popover backdrop:bg-transparent"
    >
      <div className="relative flex h-full">
        <nav aria-label="Pages" onKeyDown={onNavKeyDown} className="w-36 shrink-0 space-y-5 overflow-y-auto bg-surface px-2.5 py-5 max-[760px]:w-32 max-[760px]:px-2">
          {repositoryId !== null && tabs(name ?? "This repository", OF_REPOSITORY)}
          {tabs("RustGit", OF_APP)}
        </nav>
        {/* What was typed for one repository does not belong to the next one. */}
        <div key={`${sheet} ${repositoryId}`} {...KEYBOARD_HOME} role="group" aria-label={page.label} tabIndex={-1} className="rg-fade-anim flex min-w-0 flex-1 flex-col outline-none">
          <Suspense fallback={<p className="rg-late px-8 pt-7 text-fg-muted">Loading…</p>}>{page.view()}</Suspense>
        </div>
        <CloseKey title="Back to the history" onClick={() => setSheet(null)} className="absolute top-4 right-4 z-30" />
      </div>
      {!paletteOpen && <NoticeRegion />}
    </dialog>
  );
}
