import { create } from "zustand";

/**
 * What someone wants Git to do with a branch or a commit. Rows, menus, the
 * branch list and the command palette only say what is wanted;
 * features/branches/GitActions.tsx asks what has to be asked, runs it and
 * tells the result. So every action behaves the same wherever it starts.
 */
export type GitAction =
  /** A local branch, or a remote one that gets a local branch. */
  | { kind: "switch"; name: string }
  /** `from` says in words where the branch starts. A null `startPoint` is the current commit. */
  | { kind: "create"; startPoint: string | null; from: string; name?: string }
  | { kind: "rename"; name: string }
  | { kind: "delete"; name: string }
  | { kind: "delete_remote"; remote: string; branch: string }
  | { kind: "track"; name: string }
  | { kind: "merge"; source: string }
  | { kind: "rebase"; onto: string }
  | { kind: "cherry_pick" | "revert"; oid: string; summary: string }
  /** First push of a branch; asks for the remote when there are several. */
  | { kind: "publish"; branch: string }
  | { kind: "force_push" }
  /** Both sides have commits: merge or rebase, and push afterwards when that was the point. */
  | { kind: "integrate"; thenPush: boolean };

interface GitActionState {
  action: GitAction | null;
  finish: () => void;
}

export const useGitAction = create<GitActionState>()((set) => ({
  action: null,
  finish: () => set({ action: null }),
}));

/** Starts an action, unless another one is still being answered. */
export function askGit(action: GitAction): void {
  useGitAction.setState((state) => (state.action === null ? { action } : state));
}
