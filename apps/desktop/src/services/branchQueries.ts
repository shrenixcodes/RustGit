import { useMutation, useQueryClient, type QueryClient, type UseMutationResult } from "@tanstack/react-query";
import { ipc, type IpcError } from "./ipc";
import { queryKeys, reloadLog } from "./queryClient";
import type { IntegrationResult, RefList, StatusSnapshot } from "./types";
import { notify } from "../stores/notices";

export type BranchRequest =
  /** With a `stash`, the uncommitted changes go into one of that name first. */
  | { kind: "checkout"; name: string; stash: string | null }
  | { kind: "create"; name: string; startPoint: string | null; checkout: boolean }
  | { kind: "rename"; from: string; to: string }
  /** `was`: its last commit, for the activity list. */
  | { kind: "delete"; name: string; force: boolean; was: string | null }
  | { kind: "set_upstream"; name: string; upstream: string | null }
  | { kind: "merge"; source: string }
  | { kind: "rebase"; onto: string }
  | { kind: "cherry_pick"; oid: string }
  | { kind: "revert"; oid: string }
  | { kind: "continue" }
  | { kind: "skip" }
  | { kind: "abort" };

function describeBranchRequest(request: BranchRequest): string {
  switch (request.kind) {
    case "checkout":
      return `Switch to ${request.name}`;
    case "create":
      return `Create branch ${request.name}`;
    case "rename":
      return `Rename ${request.from} to ${request.to}`;
    case "delete":
      return `${request.force ? "Force delete" : "Delete"} branch ${request.name}${request.was === null ? "" : ` (was ${request.was.slice(0, 7)})`}`;
    case "set_upstream":
      return request.upstream === null ? `Stop tracking for ${request.name}` : `Track ${request.upstream} from ${request.name}`;
    case "merge":
      return `Merge ${request.source}`;
    case "rebase":
      return `Rebase onto ${request.onto}`;
    case "cherry_pick":
      return `Cherry-pick ${request.oid.slice(0, 7)}`;
    case "revert":
      return `Revert ${request.oid.slice(0, 7)}`;
    case "continue":
      return "Continue operation";
    case "skip":
      return "Skip the current step";
    case "abort":
      return "Abort operation";
  }
}

/** Puts the changes aside and switches. If Git does not switch, restores the newest matching stash without masking the checkout error. */
async function stashAndCheckout(repositoryId: number, name: string, message: string): Promise<StatusSnapshot> {
  await ipc.createStash(repositoryId, message, true);
  try {
    return await ipc.checkoutBranch(repositoryId, name, "keep_changes");
  } catch (error: unknown) {
    try {
      const stashes = await ipc.listStashes(repositoryId);
      const newest = stashes[0];
      if (newest?.message.endsWith(message)) {
        const restored = await ipc.applyStash(repositoryId, newest.oid, true);
        if (restored.outcome === "conflicts") {
          notify(`Could not switch to ${name}, and restoring the stashed changes produced conflicts.`, {
            tone: "attention",
          });
        }
      }
    } catch {
      // Preserve the original checkout error if restoring the stash also fails.
      notify(
        `Could not switch to ${name}, and your changes could not be restored automatically. They are still in your stash.`,
        { tone: "attention" },
      );
    }
    throw error;
  }
}

/** Outcome of a branch operation, normalised for display. */
export type BranchOutcome =
  | { kind: "refs"; refs: RefList }
  | { kind: "status"; status: StatusSnapshot }
  | { kind: "integration"; result: IntegrationResult };

/**
 * Branch and integration operations. Results never update caches
 * optimistically: status, refs, history, worktrees and commit context are refetched
 * (EVENT_CONTRACT.md invalidation rules).
 */
export function useBranchOperation(repositoryId: number): UseMutationResult<BranchOutcome, IpcError, BranchRequest> {
  const client: QueryClient = useQueryClient();
  return useMutation({
    // Serialize branch mutations per repository so Git ref/HEAD updates cannot race each other.
    scope: { id: `branch-${repositoryId}` },
    mutationFn: async (request: BranchRequest): Promise<BranchOutcome> => {
      switch (request.kind) {
        case "checkout":
          return {
            kind: "status",
            status: await (request.stash === null
              ? ipc.checkoutBranch(repositoryId, request.name, "keep_changes")
              : stashAndCheckout(repositoryId, request.name, request.stash)),
          };
        case "create":
          return { kind: "refs", refs: await ipc.createBranch(repositoryId, request.name, request.startPoint, request.checkout) };
        case "rename":
          return { kind: "refs", refs: await ipc.renameBranch(repositoryId, request.from, request.to) };
        case "delete":
          return { kind: "refs", refs: await ipc.deleteBranch(repositoryId, request.name, request.force) };
        case "set_upstream":
          return { kind: "refs", refs: await ipc.setUpstream(repositoryId, request.name, request.upstream) };
        case "merge":
          return { kind: "integration", result: await ipc.mergeBranch(repositoryId, request.source, "default") };
        case "rebase":
          return { kind: "integration", result: await ipc.rebaseBranch(repositoryId, request.onto) };
        case "cherry_pick":
          return { kind: "integration", result: await ipc.cherryPick(repositoryId, [request.oid]) };
        case "revert":
          return { kind: "integration", result: await ipc.revertCommit(repositoryId, request.oid) };
        case "continue":
          return { kind: "integration", result: await ipc.continueOperation(repositoryId) };
        case "skip":
          return { kind: "integration", result: await ipc.skipOperation(repositoryId) };
        case "abort":
          return { kind: "status", status: await ipc.abortOperation(repositoryId) };
      }
    },
    meta: {
      operation: "Branch operation",
      repositoryId,
      describe: (variables: unknown) => describeBranchRequest(variables as BranchRequest),
    },
    onSettled: (_data, _error, request) => {
      void client.invalidateQueries({ queryKey: queryKeys.status(repositoryId) });
      void client.invalidateQueries({ queryKey: queryKeys.refs(repositoryId) });
      void client.invalidateQueries({ queryKey: queryKeys.worktrees(repositoryId) });
      void reloadLog(client, repositoryId);
      if (request.kind === "checkout" && request.stash !== null) {
        void client.invalidateQueries({ queryKey: queryKeys.stashes(repositoryId) });
      }
      if (request.kind !== "rename" && request.kind !== "delete" && request.kind !== "set_upstream") {
        void client.invalidateQueries({ queryKey: queryKeys.diffs(repositoryId) });
        void client.invalidateQueries({ queryKey: queryKeys.totals(repositoryId) });
      }
      if (
        request.kind !== "rename" &&
        request.kind !== "delete" &&
        !(request.kind === "create" && !request.checkout)
      ) {
        void client.invalidateQueries({ queryKey: queryKeys.commitContext(repositoryId) });
      }
    },
  });
}
