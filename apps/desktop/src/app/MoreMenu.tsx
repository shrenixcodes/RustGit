import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Ellipsis } from "lucide-react";
import { Menu, type MenuItem } from "../components/Menu";
import { cancelOperation, networkActions } from "../services/network";
import { queryKeys } from "../services/queries";
import { useRemotes } from "../services/repositoryQueries";
import type { BranchStatus } from "../services/types";
import { useActivity } from "../stores/activity";
import { askGit } from "../stores/gitAction";
import { usePreferences } from "../stores/preferences";
import { useUi, type Sheet } from "../stores/ui";
import { formatShortcut } from "./shortcuts";
import { smallKey } from "./SmallKey";
import { useVisibleOperation } from "./useWork";

/** A failure to start is told by the network service itself. */
const ignore = (): void => {};

/** Everything that is not needed every day. */
export function MoreMenu({ repositoryId, branch, compact }: { repositoryId: number | null; branch: BranchStatus | undefined; compact: boolean }) {
  const client: QueryClient = useQueryClient();
  const failures: number = useActivity((state) => state.unseenFailures);
  const remotes = useRemotes(repositoryId);
  const { setSheet, setForm, setPaletteOpen } = useUi.getState();
  const { setActivityOpen } = usePreferences.getState();
  const activityOpen: boolean = usePreferences((state) => state.activityOpen);
  const operation = useVisibleOperation(repositoryId);

  const page = (id: Exclude<Sheet, null>, label: string, shortcut?: string): MenuItem => ({ id, label, hint: shortcut === undefined ? undefined : formatShortcut(shortcut), run: () => setSheet(id) });
  const ofRepository = (): MenuItem[] => {
    if (repositoryId === null) return [];
    const actions = networkActions(repositoryId);
    const tracks: boolean = branch !== undefined && branch.head !== null && branch.upstream !== null;
    const without: boolean = remotes.data?.length === 0;
    return [
      { id: "fetch", label: "Fetch", hint: formatShortcut("Mod+Shift+F"), disabled: without, run: () => void actions.fetch(null).catch(ignore) },
      { id: "pull", label: "Pull", hint: formatShortcut("Mod+Shift+L"), disabled: !tracks, run: () => void actions.pull(usePreferences.getState().pullMode).catch(ignore) },
      { id: "push", label: "Push", hint: formatShortcut("Mod+Shift+U"), disabled: !tracks, run: () => void actions.push({ setUpstream: false, forceWithLease: false }).catch(ignore) },
      { id: "force", label: "Force push…", disabled: !tracks, run: () => askGit({ kind: "force_push" }) },
      { id: "branch", label: "New branch…", hint: formatShortcut("Mod+Shift+N"), group: true, run: () => askGit({ kind: "create", startPoint: null, from: branch?.head ?? "the current commit" }) },
      page("compare", "Compare…"),
      page("stashes", "Stash…"),
      page("remotes", "Remotes…"),
      page("worktrees", "Worktrees…"),
      { id: "refresh", label: "Read everything again", hint: formatShortcut("F5"), group: true, run: () => void client.invalidateQueries({ queryKey: queryKeys.repository(repositoryId) }) },
    ];
  };
  const items: MenuItem[] = [
    ...(operation?.cancellable === true ? [{ id: "stop", label: `Stop: ${operation.label}`, run: () => void cancelOperation(operation.operationId).catch(ignore) }] : []),
    ...ofRepository().map((item, index) => (index === 0 ? { ...item, group: true as const } : item)),
    ...(repositoryId === null ? [{ id: "clone", label: "Clone…", run: () => setForm("clone") }, { id: "create", label: "New repository…", hint: formatShortcut("Mod+N"), run: () => setForm("create") }] : []),
    { id: "activity", label: activityOpen ? "Hide activity" : failures > 0 ? `Activity, ${failures} failed` : "Activity", hint: formatShortcut("Mod+J"), run: () => setActivityOpen(!activityOpen) },
    { ...page("settings", "Settings…", "Mod+,"), group: true },
    page("shortcuts", "Keyboard shortcuts…", "?"),
    { id: "commands", label: "All commands…", hint: formatShortcut("Mod+K"), run: () => setPaletteOpen(true) },
  ];

  return (
    <Menu
      label={failures > 0 ? `More, ${failures === 1 ? "1 operation" : `${failures} operations`} failed` : "More"}
      align="end"
      items={items}
      className={smallKey(compact)}
      trigger={
        <>
          <Ellipsis aria-hidden className="size-4.5" />
          {failures > 0 && <span aria-hidden className="absolute top-1 right-1 size-2 rounded-full bg-danger" />}
        </>
      }
    />
  );
}
