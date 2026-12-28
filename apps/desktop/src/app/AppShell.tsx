import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Button } from "../components/Button";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { ErrorNotice } from "../components/ErrorNotice";
import { UpdateBanner } from "../components/UpdateBanner";
import { GitActions } from "../features/branches/GitActions";
import { RepositoriesView } from "../features/repositories/RepositoriesView";
import { useRepositoryActions } from "../features/repositories/useRepositoryActions";
import { toIpcError } from "../services/ipc";
import { networkActions, useAutoFetch, useOperationEvents } from "../services/network";
import { queryKeys, useRepositories, useRepositoryStatus } from "../services/queries";
import { useRepositoryWatcher } from "../services/repositoryEvents";
import type { BranchStatus, RepositoryEntry } from "../services/types";
import { splitPath } from "../services/folders";
import { UpdateInstallProvider } from "../services/updateInstall";
import { askGit } from "../stores/gitAction";
import { usePreferences } from "../stores/preferences";
import { useUi } from "../stores/ui";
import { lastActiveRepositoryPath, useWorkspace } from "../stores/workspace";
import { ThreadView } from "../thread/ThreadView";
import { ActivityPanel } from "./ActivityPanel";
import { CloseQuestion } from "./CloseQuestion";
import { CommandPalette } from "./CommandPalette";
import { CredentialPrompt } from "./CredentialPrompt";
import { NoticeRegion } from "./NoticeRegion";
import { Sheet } from "./Sheet";
import { useNoBrowserHabits, useShortcuts } from "./shortcuts";
import { TopBar } from "./TopBar";
import { useCompact } from "./useCompact";
import { useKeyboardHome } from "./useKeyboardHome";

const CloneDialog = lazy(() => import("../features/repositories/CloneDialog").then((m) => ({ default: m.CloneDialog })));
const NewRepositoryDialog = lazy(() => import("../features/repositories/NewRepositoryDialog").then((m) => ({ default: m.NewRepositoryDialog })));

/**
 * One window: the device with where you are and the keys for what comes next,
 * and below it the history of the repository. Without a repository the list of
 * them is in its place. Everything else opens over it.
 */
export function AppShell() {
  const repositoryId: number | null = useWorkspace((state) => state.activeRepositoryId);
  const activityOpen: boolean = usePreferences((state) => state.activityOpen);
  const compact: boolean = useCompact();
  const paletteOpen: boolean = useUi((state) => state.paletteOpen);
  const sheetOpen: boolean = useUi((state) => state.sheet !== null);
  const form = useUi((state) => state.form);

  useGlobalShortcuts();
  useNoBrowserHabits();
  useKeyboardHome();
  const reopening: string | null = useRestoreLastRepository();
  useRepositoryWatcher(repositoryId);
  const autoFetch: boolean = usePreferences((state) => state.autoFetch);
  useAutoFetch(repositoryId, autoFetch);
  useOperationEvents();

  return (
    <UpdateInstallProvider>
      <div className="flex h-full flex-col bg-bg text-fg">
        <TopBar reopening={reopening} />
        <UpdateBanner />
        <main className={`flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-surface ${compact ? "mx-2.5" : "mx-4"} ${activityOpen ? "" : compact ? "mb-2.5" : "mb-3.5"}`}>
          {repositoryId === null ? (
            reopening === null ? (
              <RepositoriesView start />
            ) : (
              <p className="rg-late p-8 text-fg-muted">Opening {reopening}…</p>
            )
          ) : (
            <ErrorBoundary key={repositoryId} fallback={(error, retry) => <RepositoryFailure error={error} onRetry={retry} />}>
              <ThreadView repositoryId={repositoryId} />
            </ErrorBoundary>
          )}
        </main>
        {activityOpen && <ActivityPanel />}
        <Sheet />
        {repositoryId !== null && <GitActions key={repositoryId} repositoryId={repositoryId} />}
        <Suspense fallback={null}>
          {form === "clone" && <CloneDialog />}
          {form === "create" && <NewRepositoryDialog />}
        </Suspense>
        <CredentialPrompt />
        <CloseQuestion />
        <div aria-hidden data-on={paletteOpen || sheetOpen || undefined} className="rg-scrim" />
        {paletteOpen && <CommandPalette />}
        {/* A modal page makes everything outside it inert, so it has a region of its own. */}
        {!sheetOpen && <NoticeRegion />}
      </div>
    </UpdateInstallProvider>
  );
}

/** One repository that cannot be drawn must not keep the person from the others. */
function RepositoryFailure({ error, onRetry }: { error: Error; onRetry: () => void }) {
  const closeRepository = useWorkspace((state) => state.closeRepository);
  return (
    <div className="p-6">
      <ErrorNotice
        title="RustGit cannot show this repository"
        error={toIpcError(error)}
        actions={
          <>
            <Button onClick={onRetry}>Try again</Button>
            <Button onClick={closeRepository}>Choose another repository</Button>
          </>
        }
      />
    </div>
  );
}

function useGlobalShortcuts(): void {
  const client: QueryClient = useQueryClient();
  const repositoryId: number | null = useWorkspace((state) => state.activeRepositoryId);
  const { openFolder } = useRepositoryActions();
  const { setZoom, setScale, stepScale, togglePersonality, setActivityOpen } = usePreferences.getState();
  const { setSwitcher, setPaletteOpen, setSheet, setForm, requestSearchFocus } = useUi.getState();
  const branch: BranchStatus | undefined = useRepositoryStatus(repositoryId).data?.branch;
  const opened: boolean = repositoryId !== null;
  const tracks: boolean = opened && branch !== undefined && branch.head !== null && branch.upstream !== null;
  // A failure to start is told by the network service itself.
  const network = networkActions(repositoryId ?? -1);
  const ignore = (): void => {};

  const palette = (): void => setPaletteOpen(!useUi.getState().paletteOpen);
  const switcher = (which: "repository" | "branch"): void => setSwitcher(useUi.getState().switcher === which ? null : which);
  const refresh = (): void => void client.invalidateQueries({ queryKey: queryKeys.repositories });

  useShortcuts([
    { shortcut: "Mod+K", run: palette, allowInInput: true, allowOverPage: true },
    { shortcut: "Mod+Shift+P", run: palette, allowInInput: true, allowOverPage: true },
    { shortcut: "Mod+F", run: requestSearchFocus, enabled: opened, allowInInput: true },
    { shortcut: "/", run: requestSearchFocus, enabled: opened },
    { shortcut: "Mod+1", run: () => setZoom("thread"), enabled: opened, allowInInput: true },
    { shortcut: "Mod+2", run: () => setZoom("map"), enabled: opened, allowInInput: true },
    { shortcut: "Mod+B", run: () => switcher("branch"), enabled: opened, allowInInput: true },
    { shortcut: "Mod+Shift+N", run: () => askGit({ kind: "create", startPoint: null, from: branch?.head ?? "the current commit" }), enabled: opened, allowInInput: true },
    { shortcut: "Mod+Shift+F", run: () => void network.fetch(null).catch(ignore), enabled: opened, allowInInput: true },
    { shortcut: "Mod+Shift+L", run: () => void network.pull(usePreferences.getState().pullMode).catch(ignore), enabled: tracks, allowInInput: true },
    // Not while writing: what is pushed cannot be taken back.
    { shortcut: "Mod+Shift+U", run: () => void network.push({ setUpstream: false, forceWithLease: false }).catch(ignore), enabled: tracks },
    { shortcut: "Mod+P", run: () => switcher("repository"), enabled: opened, allowInInput: true },
    { shortcut: "Mod+O", run: () => void openFolder(), allowInInput: true },
    { shortcut: "Mod+N", run: () => setForm("create"), allowInInput: true },
    { shortcut: "Mod+Shift+O", run: () => setSheet("repositories"), allowInInput: true },
    { shortcut: "Mod+J", run: () => setActivityOpen(!usePreferences.getState().activityOpen), allowInInput: true },
    { shortcut: "Mod+R", run: refresh, allowInInput: true },
    { shortcut: "F5", run: refresh, allowInInput: true },
    { shortcut: "Mod++", run: () => stepScale(1), allowInInput: true, allowOverPage: true },
    { shortcut: "Mod+-", run: () => stepScale(-1), allowInInput: true, allowOverPage: true },
    { shortcut: "Mod+0", run: () => setScale(1), allowInInput: true, allowOverPage: true },
    { shortcut: "Mod+Shift+D", run: togglePersonality, allowInInput: true, allowOverPage: true },
    { shortcut: "Mod+,", run: () => setSheet("settings"), allowInInput: true, allowOverPage: true },
    { shortcut: "?", run: () => setSheet("shortcuts"), allowOverPage: true },
  ]);
}

/**
 * Reopens the repository that was active last time. It is matched by path in
 * the current registry and opened through the backend, so a repository that
 * was removed, moved or deleted is never shown as if it were available.
 * Returns its name for as long as that takes: until then the list of all
 * repositories would only flash up.
 */
function useRestoreLastRepository(): string | null {
  const repositories = useRepositories();
  const { open } = useRepositoryActions();
  const attempted = useRef<boolean>(false);
  const [reopening, setReopening] = useState<string | null>(() => {
    const path: string | null = lastActiveRepositoryPath();
    return path === null || useWorkspace.getState().activeRepositoryId !== null ? null : splitPath(path).name;
  });

  useEffect(() => {
    if (attempted.current || repositories.isPending) return;
    attempted.current = true;
    const done = (): void => setReopening(null);
    const path: string | null = lastActiveRepositoryPath();
    const nothingOpen: boolean = useWorkspace.getState().activeRepositoryId === null;
    const entry: RepositoryEntry | undefined = nothingOpen ? repositories.data?.find((candidate) => candidate.path === path) : undefined;
    // Not registered any more (removed, or a different data directory): nothing to reopen.
    if (entry === undefined) done();
    else void open(entry.id, `Could not reopen ${entry.name}`).finally(done);
  }, [repositories.isPending, repositories.data, open]);
  return reopening;
}
