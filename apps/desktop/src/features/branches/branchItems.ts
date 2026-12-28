import type { MenuItem } from "../../components/Menu";
import { networkActions } from "../../services/network";
import type { HeadState, RefEntry, Remote } from "../../services/types";
import { askGit } from "../../stores/gitAction";
import { useUi } from "../../stores/ui";
import { isCurrent } from "../history/RefNames";
import { splitRemoteRef } from "./names";

export interface BranchPlace {
  repositoryId: number;
  head: HeadState | undefined;
  remotes: readonly Remote[];
}

/** A failure to start is told by the network service itself. */
const ignore = (): void => {};

/** What one can do with a branch or a tag, in the same words and order wherever it is shown. */
export function branchItems(entry: RefEntry, { repositoryId, head, remotes }: BranchPlace): MenuItem[] {
  const name: string = entry.shortName;
  const current: string | null = head?.kind === "branch" ? head.name : null;
  const here: string = current ?? "the current commit";
  const branchHere: MenuItem = { id: "new", label: "New branch from here…", group: true, run: () => askGit({ kind: "create", startPoint: name, from: name }) };
  const compare: MenuItem = { id: "compare", label: `Compare with ${here}`, run: () => useUi.getState().openCompare(current ?? "HEAD", name) };
  if (entry.kind === "tag") return [branchHere, compare];

  const items: MenuItem[] = [];
  const isHere: boolean = isCurrent(entry, head);
  if (!isHere) {
    items.push({ id: "switch", label: "Switch", run: () => askGit({ kind: "switch", name }) });
    if (current !== null) {
      items.push({ id: "merge", label: `Merge into ${current}…`, run: () => askGit({ kind: "merge", source: name }) });
      items.push({ id: "rebase", label: `Rebase ${current} onto it…`, run: () => askGit({ kind: "rebase", onto: name }) });
    }
    items.push(compare);
  }
  items.push(branchHere);

  if (entry.kind === "remote") {
    const target = splitRemoteRef(name, remotes);
    if (target !== null) items.push({ id: "delete", label: `Delete on ${target.remote}…`, group: true, destructive: true, run: () => askGit({ kind: "delete_remote", ...target }) });
    return items;
  }

  if (remotes.length > 0) {
    if (entry.upstream === null || entry.upstreamGone) items.push({ id: "publish", label: "Publish…", run: () => askGit({ kind: "publish", branch: name }) });
    else
      items.push({
        id: "push",
        label: `Push to ${entry.upstream}`,
        disabled: (entry.ahead ?? 0) === 0,
        run: () => void networkActions(repositoryId).push({ branch: name, setUpstream: false, forceWithLease: false }).catch(ignore),
      });
    items.push({ id: "track", label: "Set upstream…", run: () => askGit({ kind: "track", name }) });
  }
  items.push({ id: "rename", label: "Rename…", group: true, run: () => askGit({ kind: "rename", name }) });
  if (!isHere) items.push({ id: "delete", label: "Delete…", destructive: true, run: () => askGit({ kind: "delete", name }) });
  return items;
}

/** How a local branch stands to the one it follows. */
export function describeUpstream(entry: RefEntry): string {
  if (entry.upstream === null) return "not published";
  if (entry.upstreamGone) return `${entry.upstream} is gone`;
  const parts: string[] = [];
  if ((entry.behind ?? 0) > 0) parts.push(`${entry.behind} to pull`);
  if ((entry.ahead ?? 0) > 0) parts.push(`${entry.ahead} to push`);
  return parts.length === 0 ? `same as ${entry.upstream}` : `${parts.join(", ")} (${entry.upstream})`;
}
