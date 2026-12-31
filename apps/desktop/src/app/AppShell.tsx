import { lazy, Suspense } from "react";
import { Button } from "../components/Button";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { ErrorNotice } from "../components/ErrorNotice";
import { UpdateBanner } from "../components/UpdateBanner";
import { GitActions } from "../features/branches/GitActions";
import { RepositoriesView } from "../features/repositories/RepositoriesView";
import { toIpcError } from "../services/ipc";
import { useAutoFetch, useOperationEvents } from "../services/network";
import { useRepositoryWatcher } from "../services/repositoryEvents";
import { UpdateInstallProvider } from "../services/updateInstall";
import { usePreferences } from "../stores/preferences";
import { useUi } from "../stores/ui";
import { useWorkspace } from "../stores/workspace";
import { ThreadView } from "../thread/ThreadView";
import { ActivityPanel } from "./ActivityPanel";
import { CloseQuestion } from "./CloseQuestion";
import { CommandPalette } from "./CommandPalette";
import { CredentialPrompt } from "./CredentialPrompt";
import { NoticeRegion } from "./NoticeRegion";
import { Sheet } from "./Sheet";
import { useNoBrowserHabits } from "./shortcuts";
import { TopBar } from "./TopBar";
import { useCompact } from "./useCompact";
import { useGlobalShortcuts } from "./useGlobalShortcuts";
import { KEYBOARD_HOME, useKeyboardHome } from "./useKeyboardHome";
import { useRestoreLastRepository } from "./useRestoreLastRepository";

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
        <main {...KEYBOARD_HOME} tabIndex={-1} className={`flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-surface outline-none ${compact ? "mx-2.5" : "mx-4"} ${activityOpen ? "" : compact ? "mb-2.5" : "mb-3.5"}`}>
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
        {/* Modal pages and the command palette make everything outside them inert, so they host their own region. */}
        {!sheetOpen && !paletteOpen && <NoticeRegion />}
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
