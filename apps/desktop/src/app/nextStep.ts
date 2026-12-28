import { countChanges, type StatusCounts } from "../features/changes/changeLabels";
import { formatRelative } from "../features/history/time";
import type { BranchStatus, RefEntry, Remote, StatusSnapshot } from "../services/types";

/** What would bring this repository and its remote together. */
export type NextStep = "publish_repository" | "publish_branch" | "sync" | "pull" | "push" | "fetch";

export function nextStepFor(branch: BranchStatus, remotes: readonly Remote[], refs: readonly RefEntry[]): NextStep {
  if (remotes.length === 0) return "publish_repository";
  // Without a commit or a branch there is nothing to push.
  if (branch.head === null || branch.oid === null) return "fetch";
  const gone: boolean = refs.some((ref) => ref.kind === "local" && ref.shortName === branch.head && ref.upstreamGone);
  if (branch.upstream === null || gone) return "publish_branch";
  if (branch.ahead > 0 && branch.behind > 0) return "sync";
  return branch.behind > 0 ? "pull" : branch.ahead > 0 ? "push" : "fetch";
}

/** What a key says, and whether it has something to do. */
export interface KeyState {
  label: string;
  sub: string;
  title: string;
  lit: boolean;
  /** Pressing it would do nothing. */
  idle: boolean;
}

const plural = (count: number, one: string, many: string): string => `${count.toLocaleString("en")} ${count === 1 ? one : many}`;
/** There is no room for a word behind a number of four digits. */
const short = (count: number, one: string, many: string): string => (count >= 1000 ? count.toLocaleString("en") : plural(count, one, many));

export function fetchKey(remotes: readonly Remote[], fetchedAt: number | null): KeyState {
  const none: boolean = remotes.length === 0;
  // Before today only the day: there is no room for the time.
  const when: string | undefined = fetchedAt === null ? undefined : formatRelative(Math.floor(fetchedAt / 1000)).split(",")[0];
  const sub: string = none ? "no remote" : (when ?? (remotes.length === 1 ? (remotes[0] as Remote).name : `${remotes.length} remotes`));
  return { label: "fetch", sub, title: none ? "There is no remote to ask for new commits" : "Look for new commits on the remotes, and change nothing here", lit: false, idle: none };
}

/** Why there is nothing to pull or push without an upstream. */
function without({ head, oid }: BranchStatus): string {
  return head === null ? "no branch" : oid === null ? "no commits" : "no upstream";
}

export function pullKey(step: NextStep, branch: BranchStatus): KeyState {
  const { behind, upstream, head } = branch;
  const key = (sub: string, title: string, lit: boolean, idle = false): KeyState => ({ label: "pull", sub, title, lit, idle });
  switch (step) {
    case "publish_repository":
      return key("no remote", "This repository is only on this computer", false, true);
    case "publish_branch":
      return key("local only", "This branch is only on this computer", false, true);
    case "sync":
    case "pull":
      return key(short(behind, "commit", "commits"), `Get ${plural(behind, "commit", "commits")} from ${upstream ?? "the remote"}`, true);
    default:
      if (head === null || upstream === null) return key(without(branch), "There is nowhere to pull from", false, true);
      return key("up to date", `Look for new commits in ${upstream}, and take them over`, false);
  }
}

export function pushKey(step: NextStep, branch: BranchStatus): KeyState {
  const { ahead, behind, upstream, head, oid } = branch;
  const there: string = upstream ?? "the remote";
  const key = (label: string, sub: string, title: string, lit = true): KeyState => ({ label, sub, title, lit, idle: !lit });
  switch (step) {
    case "publish_repository":
      return key("publish", "repository", "Put this repository on GitHub or another remote");
    case "publish_branch":
      return key("publish", "new branch", "Push this branch for the first time");
    case "sync":
      return key("push", "pulls first", `Get ${plural(behind, "commit", "commits")} from ${there}, then push ${plural(ahead, "commit", "commits")}`);
    case "push":
      return key("push", short(ahead, "commit", "commits"), `Push ${plural(ahead, "commit", "commits")} to ${there}`);
    default:
      return key("push", head === null || oid === null ? without(branch) : "all pushed", "There is nothing to push", false);
  }
}

export function commitKey({ files, inProgress }: StatusSnapshot, amending: boolean): KeyState {
  const { staged, conflicted }: StatusCounts = countChanges(files);
  const key = (label: string, sub: string, title: string, lit: boolean): KeyState => ({ label, sub, title, lit, idle: false });
  if (conflicted > 0) return key("commit", short(conflicted, "conflict", "conflicts"), "Show the conflicts: they have to be resolved first", false);
  if (inProgress === "merging") return key("commit", "the merge", "Commit the merge", true);
  if (amending) return key("amend", staged > 0 ? short(staged, "file", "files") : "last commit", "Replace the last commit", true);
  if (staged > 0) return key("commit", short(staged, "file", "files"), `Commit ${plural(staged, "file", "files")}`, true);
  if (files.length > 0) return key("commit", "none staged", "Nothing is staged yet: show the changes", false);
  return key("commit", "no changes", "There is nothing to commit", false);
}
