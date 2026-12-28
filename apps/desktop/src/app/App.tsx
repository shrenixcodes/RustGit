import { useEffect, useState } from "react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { AppShell } from "./AppShell";
import { Button } from "../components/Button";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { ErrorNotice } from "../components/ErrorNotice";
import { toIpcError } from "../services/ipc";
import { createQueryClient, useSettings } from "../services/queries";
import { scaleWindow } from "../services/window";
import { applyTheme, rememberedTheme } from "../styles/theme";
import type { ThemePreference } from "../services/types";
import { applyPreferences, usePreferences, type MotionPreference, type Personality } from "../stores/preferences";
import { useWorkspace } from "../stores/workspace";

export function App() {
  const [queryClient] = useState<QueryClient>(createQueryClient);
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeController />
      <PreferencesController />
      <ErrorBoundary fallback={(error) => <AppFailure error={error} />}>
        <AppShell />
      </ErrorBoundary>
    </QueryClientProvider>
  );
}

/** The last way out: start again, without opening the repository that was open. */
function AppFailure({ error }: { error: Error }) {
  const closeRepository = useWorkspace((state) => state.closeRepository);
  return (
    <div className="p-6">
      <ErrorNotice
        title="RustGit ran into a problem and stopped drawing"
        error={toIpcError(error)}
        actions={
          <Button
            onClick={() => {
              closeRepository();
              window.location.reload();
            }}
          >
            Start again
          </Button>
        }
      />
    </div>
  );
}

/** Applies the saved theme preference (that of the last session until settings load or if they fail). */
function ThemeController() {
  const settings = useSettings();
  const theme: ThemePreference = settings.data?.theme ?? rememberedTheme();
  useEffect(() => applyTheme(theme), [theme]);
  return null;
}

/** Mirrors the workspace personality and motion preferences onto the document root, and the size onto the window. */
function PreferencesController() {
  const personality: Personality = usePreferences((state) => state.personality);
  const motion: MotionPreference = usePreferences((state) => state.motion);
  const scale: number = usePreferences((state) => state.scale);
  useEffect(() => applyPreferences({ personality, motion }, document.documentElement), [personality, motion]);
  useEffect(() => scaleWindow(scale), [scale]);
  return null;
}
