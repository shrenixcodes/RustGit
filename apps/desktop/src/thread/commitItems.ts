import type { MenuItem } from "../components/Menu";
import type { HeadState, LogCommit } from "../services/types";
import { askGit } from "../stores/gitAction";
import { useUi } from "../stores/ui";

/** What one can do with a commit, wherever it is shown. `headOid` is the commit that is checked out. */
export function commitItems(commit: Pick<LogCommit, "oid" | "summary">, head: HeadState | undefined, headOid: string | null): MenuItem[] {
  const { oid, summary } = commit;
  if (head === undefined || head.kind === "unborn") return [];
  const current: boolean = oid === headOid;
  const items: MenuItem[] = [];
  if (head.kind === "branch") {
    items.push({ id: "revert", label: "Revert…", run: () => askGit({ kind: "revert", oid, summary }) });
    if (!current) items.push({ id: "cherry-pick", label: "Cherry-pick…", run: () => askGit({ kind: "cherry_pick", oid, summary }) });
  }
  items.push({ id: "branch", label: "New branch here…", run: () => askGit({ kind: "create", startPoint: oid, from: `${oid.slice(0, 7)}, “${summary}”` }) });
  if (!current) items.push({ id: "compare", label: "Compare…", run: () => useUi.getState().openCompare(oid, "HEAD") });
  return items;
}
