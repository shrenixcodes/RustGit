import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Kbd } from "../components/Kbd";
import { Picker, type PickerOption } from "../components/Picker";
import { countChanges } from "../features/changes/changeLabels";
import { useRepositoryActions, type RepositoryActions } from "../features/repositories/useRepositoryActions";
import { networkActions, PULL_LABEL } from "../services/network";
import { queryKeys, useRefs, useRepositories, useRepositoryStatus, useSetTheme, useStaging } from "../services/queries";
import { useRemotes } from "../services/repositoryQueries";
import type { RefEntry, StatusSnapshot } from "../services/types";
import { askGit } from "../stores/gitAction";
import { notify } from "../stores/notices";
import { usePreferences, type Zoom } from "../stores/preferences";
import { useUi } from "../stores/ui";
import { LOOSE_END, useWorkspace } from "../stores/workspace";
import { canAmend } from "../thread/useCommitComposer";
import { PAGE_DIALOG } from "./shortcuts";

export interface PaletteCommand {
  id: string;
  title: string;
  group: string;
  shortcut?: string;
  run: () => void;
}

/**
 * Subsequence match score (higher is better); null when the query does not
 * match. Consecutive characters and word starts score higher.
 */
export function fuzzyScore(text: string, query: string): number | null {
  const haystack: string = text.toLowerCase();
  const needle: string = query.toLowerCase().replace(/\s+/g, "");
  if (needle === "") return 0;
  let score = 0;
  let position = -1;
  let streak = 0;
  for (const char of needle) {
    const found: number = haystack.indexOf(char, position + 1);
    if (found < 0) return null;
    streak = found === position + 1 ? streak + 1 : 0;
    const wordStart: boolean = found === 0 || /[\s/._-]/.test(haystack[found - 1] ?? "");
    score += 1 + streak * 2 + (wordStart ? 3 : 0);
    position = found;
  }
  return score - haystack.length * 0.01;
}

/** Everything RustGit can do, and every place in it, by name. */
export function CommandPalette() {
  const setOpen = useUi((state) => state.setPaletteOpen);
  const [query, setQuery] = useState<string>("");
  const dialog = useRef<HTMLDialogElement>(null);
  const { usual, named } = useCommands();
  const close = (): void => setOpen(false);

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const element: HTMLDialogElement | null = dialog.current;
    if (element === null) return;
    if (typeof element.showModal === "function" && !element.open) element.showModal();
    else element.setAttribute("open", "");
    element.querySelector<HTMLElement>("input")?.focus();
    return () => {
      if (typeof element.close === "function" && element.open) element.close();
      previousFocus?.focus();
    };
  }, []);

  const typed: string = query.trim();
  const repositoryId: number | null = useWorkspace((state) => state.activeRepositoryId);
  const visible: PaletteCommand[] = useMemo(() => {
    if (typed === "") return usual;
    const found: PaletteCommand[] = [...usual, ...named]
      .map((command) => ({ command, score: fuzzyScore(command.title, typed) }))
      .filter((entry): entry is { command: PaletteCommand; score: number } => entry.score !== null)
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.command);
    if (repositoryId === null) return found;
    const search: PaletteCommand = {
      id: "search-for",
      group: "",
      title: `Search commits for “${typed}”`,
      run: () => {
        useUi.getState().setSearch(typed);
        useUi.getState().requestSearchFocus();
      },
    };
    // What looks like a commit id is hardly the name of a command.
    return /^[0-9a-f]{6,40}$/i.test(typed) ? [search, ...found] : [...found, search];
  }, [usual, named, typed, repositoryId]);

  const options: PickerOption[] = visible.map((command) => ({
    id: command.id,
    label: command.title,
    ...(typed === "" ? { group: command.group } : {}),
    content: (
      <>
        <span className="min-w-0 truncate">{command.title}</span>
        {command.shortcut !== undefined && (
          <span className="ml-auto pl-4">
            <Kbd shortcut={command.shortcut} plain />
          </span>
        )}
      </>
    ),
    run: () => {
      close();
      command.run();
    },
  }));

  return (
    <dialog
      ref={dialog}
      {...PAGE_DIALOG}
      aria-label="Commands"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
      className="rg-palette-anim mx-auto mt-[12vh] max-h-[min(560px,72vh)] w-[min(600px,calc(100vw-48px))] flex-col overflow-hidden rounded-2xl border border-border bg-elevated p-0 text-base text-fg shadow-popover backdrop:bg-transparent open:flex"
    >
      <Picker label="Commands" placeholder="Do anything, go anywhere" query={query} onQuery={setQuery} options={options} empty={`Nothing matches “${typed}”.`} onClose={close} />
    </dialog>
  );
}

/** A failure to start is told by the network service itself. */
const ignore = (): void => {};
const THEMES = { dark: "Dark theme", light: "Light theme", system: "System theme" } as const;
const MOTIONS = { full: "Full motion", system: "Motion as the system says", reduce: "Reduced motion" } as const;

/** What can be done now, and what is only offered by its name: there may be thousands of branches. */
function useCommands(): { usual: PaletteCommand[]; named: PaletteCommand[] } {
  const client: QueryClient = useQueryClient();
  const repositoryId: number | null = useWorkspace((state) => state.activeRepositoryId);
  const repositories = useRepositories().data;
  const actions: RepositoryActions = useRepositoryActions();
  const status: StatusSnapshot | undefined = useRepositoryStatus(repositoryId).data;
  const refs = useRefs(repositoryId).data;
  const remotes = useRemotes(repositoryId).data;
  const staging = useStaging(repositoryId ?? -1);
  const setTheme = useSetTheme();
  const preferences = usePreferences();
  const { setSheet, setSwitcher, setForm, requestSearchFocus, requestCommitFocus, revealCommit } = useUi.getState();

  const stage = (kind: "stage_all" | "unstage_all"): void => {
    staging.mutateAsync({ kind }).then(
      () => notify(kind === "stage_all" ? "Everything is staged." : "Nothing is staged any more."),
      (error: { message: string }) => notify(`Git did not do that: ${error.message}`, { tone: "attention" }),
    );
  };
  const show = (zoom: Zoom): void => {
    setSheet(null);
    preferences.setZoom(zoom);
  };

  const ofRepository = (id: number, now: StatusSnapshot): PaletteCommand[] => {
    const { branch, files } = now;
    const counts = countChanges(files);
    const network = networkActions(id);
    const tracks: boolean = branch.head !== null && branch.upstream !== null;
    const here: Omit<PaletteCommand, "group">[] = [
      { id: "write", title: "Write the next commit", shortcut: "c", run: () => requestCommitFocus() },
      ...(canAmend(now) ? [{ id: "amend", title: "Amend the last commit", run: () => requestCommitFocus(true) }] : []),
      ...(files.length === 0
        ? []
        : [
            {
              id: "review",
              title: "Review the uncommitted changes",
              run: () => {
                setSheet(null);
                useWorkspace.getState().unfold(LOOSE_END);
              },
            },
          ]),
      ...(counts.unstaged + counts.untracked === 0 ? [] : [{ id: "stage", title: "Stage everything", run: () => stage("stage_all") }]),
      ...(counts.staged === 0 ? [] : [{ id: "unstage", title: "Unstage everything", run: () => stage("unstage_all") }]),
      { id: "search", title: "Search commits", shortcut: "Mod+F", run: requestSearchFocus },
      { id: "thread", title: "History: every commit", shortcut: "Mod+1", run: () => show("thread") },
      { id: "map", title: "Map: branches, tags and merges", shortcut: "Mod+2", run: () => show("map") },
      { id: "switch", title: "Switch branch…", shortcut: "Mod+B", run: () => setSwitcher("branch") },
      { id: "branch", title: "New branch…", shortcut: "Mod+Shift+N", run: () => askGit({ kind: "create", startPoint: null, from: branch.head ?? "the current commit" }) },
      { id: "stashes", title: "Stash…", run: () => setSheet("stashes") },
      { id: "compare", title: "Compare…", run: () => setSheet("compare") },
      { id: "remotes", title: "Remotes…", run: () => setSheet("remotes") },
      { id: "worktrees", title: "Worktrees…", run: () => setSheet("worktrees") },
      { id: "refresh", title: "Read everything again", shortcut: "F5", run: () => void client.invalidateQueries({ queryKey: queryKeys.repository(id) }) },
    ];
    const remote: Omit<PaletteCommand, "group">[] =
      remotes === undefined || remotes.length === 0
        ? []
        : [
            { id: "fetch", title: "Fetch", shortcut: "Mod+Shift+F", run: () => void network.fetch(null).catch(ignore) },
            ...(tracks
              ? [
                  { id: "pull", title: "Pull", shortcut: "Mod+Shift+L", run: () => void network.pull(preferences.pullMode).catch(ignore) },
                  { id: "pull-merge", title: PULL_LABEL.merge, run: () => void network.pull("merge").catch(ignore) },
                  { id: "pull-rebase", title: PULL_LABEL.rebase, run: () => void network.pull("rebase").catch(ignore) },
                  { id: "push", title: "Push", shortcut: "Mod+Shift+U", run: () => void network.push({ setUpstream: false, forceWithLease: false }).catch(ignore) },
                  { id: "force", title: "Force push…", run: () => askGit({ kind: "force_push" }) },
                ]
              : branch.head === null
                ? []
                : [{ id: "publish", title: `Publish ${branch.head}…`, run: () => askGit({ kind: "publish", branch: branch.head as string }) }]),
          ];
    return [...here.map((command) => ({ ...command, group: "This repository" })), ...remote.map((command) => ({ ...command, group: "Remote" }))];
  };

  const usual: PaletteCommand[] = [
    ...(repositoryId === null || status === undefined ? [] : ofRepository(repositoryId, status)),
    ...[
      { id: "folder", title: "Open a folder…", shortcut: "Mod+O", run: () => void actions.openFolder() },
      { id: "clone", title: "Clone…", run: () => setForm("clone") },
      { id: "create", title: "New repository…", shortcut: "Mod+N", run: () => setForm("create") },
      { id: "repositories", title: "All repositories…", shortcut: "Mod+Shift+O", run: () => setSheet("repositories") },
      ...(repositories ?? []).filter((entry) => entry.id !== repositoryId).map((entry) => ({ id: `repository-${entry.id}`, title: `Open ${entry.name}`, run: () => void actions.open(entry.id) })),
    ].map((command) => ({ ...command, group: "Repositories" })),
    ...[
      { id: "settings", title: "Settings…", shortcut: "Mod+,", run: () => setSheet("settings") },
      { id: "shortcuts", title: "Keyboard shortcuts…", shortcut: "?", run: () => setSheet("shortcuts") },
      { id: "activity", title: preferences.activityOpen ? "Hide activity" : "Activity", shortcut: "Mod+J", run: () => preferences.setActivityOpen(!preferences.activityOpen) },
      ...(["dark", "light", "system"] as const).map((theme) => ({ id: `theme-${theme}`, title: THEMES[theme], run: () => setTheme.mutate(theme) })),
      { id: "workspace", title: preferences.personality === "deep" ? "Quiet workspace: more room" : "Deep workspace: denser and darker", shortcut: "Mod+Shift+D", run: preferences.togglePersonality },
      { id: "larger", title: "Larger", shortcut: "Mod++", run: () => preferences.stepScale(1) },
      { id: "smaller", title: "Smaller", shortcut: "Mod+-", run: () => preferences.stepScale(-1) },
      { id: "normal", title: "Normal size", shortcut: "Mod+0", run: () => preferences.setScale(1) },
      ...(["full", "system", "reduce"] as const).map((motion) => ({ id: `motion-${motion}`, title: MOTIONS[motion], run: () => preferences.setMotion(motion) })),
    ].map((command) => ({ ...command, group: "RustGit" })),
  ];

  const current: string | null = status?.branch.head ?? null;
  const named: PaletteCommand[] = (refs?.refs ?? []).flatMap((ref: RefEntry) => [
    ...(ref.kind === "tag" || (ref.kind === "local" && ref.shortName === current)
      ? []
      : [{ id: `switch-${ref.fullName}`, group: "Branches", title: `Switch to ${ref.shortName}`, run: () => askGit({ kind: "switch", name: ref.shortName }) }]),
    { id: `show-${ref.fullName}`, group: "Branches", title: `Show ${ref.shortName} on the map`, run: () => revealCommit(ref.oid, "map") },
  ]);
  return { usual, named };
}
