import { details } from "../../services/results";
import type { IntegrationResult } from "../../services/types";
import { notify, type Notice } from "../../stores/notices";
import { LOOSE_END, useWorkspace } from "../../stores/workspace";
import { pluralizeFiles } from "../text";

export type IntegrationRequest =
  | { kind: "merge"; source: string }
  | { kind: "rebase"; onto: string }
  | { kind: "cherry_pick" | "revert"; oid: string }
  | { kind: "continue" | "skip"; operation: string };

const count = (files: number): string => `${pluralizeFiles(files)} ${files === 1 ? "has" : "have"}`;

/** What an integration did to `branch`, in one sentence. */
export function describeIntegration(request: IntegrationRequest, result: IntegrationResult, branch: string): { text: string; tone: Notice["tone"] } {
  const { outcome, conflicted, reason } = result;
  const oid: string = "oid" in request ? request.oid.slice(0, 7) : "";
  const name: string = { merge: "merge", rebase: "rebase", cherry_pick: "cherry-pick", revert: "revert", continue: "", skip: "" }[request.kind] || ("operation" in request ? request.operation : "");
  if (outcome === "conflicts") {
    if (conflicted.length > 0) return { tone: "attention", text: `The ${name} stopped: ${count(conflicted.length)} conflicts.` };
    return { tone: "attention", text: `The ${name} stopped and waits for you.${reason === null ? "" : ` Git says: ${reason}`}` };
  }
  const done = (text: string): { text: string; tone: Notice["tone"] } => ({ tone: "done", text });
  switch (request.kind) {
    case "merge":
      if (outcome === "up_to_date") return done(`${branch} already has everything from ${request.source}.`);
      return done(outcome === "fast_forward" ? `Moved ${branch} forward to ${request.source}.` : `Merged ${request.source} into ${branch}.`);
    case "rebase":
      if (outcome === "up_to_date") return done(`${branch} is already on top of ${request.onto}.`);
      return done(outcome === "fast_forward" ? `Moved ${branch} forward to ${request.onto}.` : `Placed ${branch} on top of ${request.onto}.`);
    case "cherry_pick":
      return done(outcome === "up_to_date" ? `${branch} already has everything from ${oid}.` : `Applied ${oid} to ${branch}.`);
    case "revert":
      return done(outcome === "up_to_date" ? `Nothing of ${oid} is left on ${branch} to undo.` : `Undid ${oid} with a new commit.`);
    case "continue":
    case "skip":
      return done(`The ${name} is finished.`);
  }
}

/** Tells the result where everybody finds it, with a way to the conflicts or to everything that Git said. */
export function reportIntegration(request: IntegrationRequest, result: IntegrationResult, branch: string | null): void {
  const { text, tone } = describeIntegration(request, result, branch ?? "This branch");
  notify(text, {
    tone,
    action: result.conflicted.length > 0 ? { label: "Show conflicts", run: () => useWorkspace.getState().unfold(LOOSE_END) } : result.reason === null ? undefined : details,
  });
}
