import type { StartOptions } from "./network";
import type { CommandError, OperationFinishedEvent } from "./types";
import { askGit } from "../stores/gitAction";
import { notify, type Notice } from "../stores/notices";
import { usePreferences } from "../stores/preferences";
import { LOOSE_END, useWorkspace } from "../stores/workspace";

/** Fragments of what Git and ssh say when the other side does not answer (Git runs with `LC_ALL=C`). */
const UNREACHABLE = /Could not resolve host|Failed to connect|Connection (timed out|refused|reset)|Network is unreachable|Operation timed out|Could not read from remote repository/;

/** Says how an operation ended, and offers the step that helps. Whatever runs by itself stays silent. */
export function tellResult(options: StartOptions, event: OperationFinishedEvent): void {
  const { kind, label, done, background = false, thenPush = false, repositoryId } = options;
  if (background || done === undefined) return;
  if (event.outcome === "succeeded") {
    notify(kind === "fetch" && event.unchanged === true ? "Fetched. There is nothing new." : done);
  } else if (event.outcome === "cancelled") {
    notify(`${label}: cancelled.`);
  } else {
    const active: boolean = repositoryId !== null && repositoryId === useWorkspace.getState().activeRepositoryId;
    if (event.error?.kind === "diverged" && active) {
      askGit({ kind: "integrate", thenPush });
      return;
    }
    const { text, action } = explainFailure(label, event.error, active);
    notify(text, { tone: "attention", action });
  }
}

export const details: Notice["action"] = { label: "Details", run: () => usePreferences.getState().setActivityOpen(true) };

export function explainFailure(label: string, error: CommandError | null, active: boolean): { text: string; action: Notice["action"] } {
  switch (error?.kind) {
    case "push_rejected":
    case "diverged":
      return { text: error.message, action: details };
    case "operation_in_progress":
      return {
        text: `${label} stopped: there are conflicts to resolve.`,
        action: active ? { label: "Show conflicts", run: () => useWorkspace.getState().unfold(LOOSE_END) } : details,
      };
    case "would_overwrite_changes": {
      const paths: string[] = error.details?.paths ?? [];
      const named: string = paths.length === 0 ? "some files" : paths.length <= 2 ? paths.join(" and ") : `${paths[0]} and ${paths.length - 1} other files`;
      return { text: `${label} changed nothing: your uncommitted changes in ${named} are in the way. Commit or stash them first.`, action: details };
    }
    case "invalid_request":
      // A full sentence that says why.
      return { text: error.message, action: details };
    case "authentication_failed":
      return { text: `${label} failed: the remote did not accept your sign-in.`, action: details };
    default:
      return { text: UNREACHABLE.test(error?.message ?? "") ? `${label} failed: the remote cannot be reached.` : `${label} failed.`, action: details };
  }
}
