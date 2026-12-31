import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useRepositoryActions } from "../features/repositories/useRepositoryActions";
import { ignoreRejection } from "../services/events";
import { networkActions } from "../services/network";
import { queryKeys, useRepositoryStatus } from "../services/queries";
import type { BranchStatus } from "../services/types";
import { askGit } from "../stores/gitAction";
import { usePreferences } from "../stores/preferences";
import { useUi } from "../stores/ui";
import { useWorkspace } from "../stores/workspace";
import { useShortcuts } from "./shortcuts";

/** Registers window-level shortcuts for RustGit actions and navigation. */
export function useGlobalShortcuts(): void {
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
    { shortcut: "Mod+Shift+F", run: () => void network.fetch(null).catch(ignoreRejection), enabled: opened, allowInInput: true },
    { shortcut: "Mod+Shift+L", run: () => void network.pull(usePreferences.getState().pullMode).catch(ignoreRejection), enabled: tracks, allowInInput: true },
    // Not while writing: what is pushed cannot be taken back.
    { shortcut: "Mod+Shift+U", run: () => void network.push({ setUpstream: false, forceWithLease: false }).catch(ignoreRejection), enabled: tracks },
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
