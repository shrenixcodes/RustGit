import { useEffect, useState, type ReactNode } from "react";
import { useIsMutating } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Check, Download, FolderOpen, Plus, RefreshCw, Square } from "lucide-react";
import { useRepositoryActions } from "../features/repositories/useRepositoryActions";
import { cancelOperation, networkActions, sync } from "../services/network";
import { queryKeys, useRefs } from "../services/queries";
import { useRemotes } from "../services/repositoryQueries";
import type { OperationKind, StatusSnapshot } from "../services/types";
import { askGit } from "../stores/gitAction";
import { runningOperations, useOperations, type NetworkOperation } from "../stores/operations";
import { usePreferences } from "../stores/preferences";
import { useUi } from "../stores/ui";
import { DeviceKey } from "./DeviceKey";
import { commitKey, fetchKey, nextStepFor, pullKey, pushKey, type KeyState, type NextStep } from "./nextStep";
import { useLastFetch } from "./useWork";

/** A failure to start is told by the network service itself. */
const ignore = (): void => {};
/** A key that is still being read says nothing yet. */
const WAITING: KeyState = { label: "", sub: "", title: "", lit: false, idle: true };
/** What is over before that need not be stopped; the key would only flicker. */
const WORTH_STOPPING_MS = 700;
const DOING: Partial<Record<OperationKind, string>> = { fetch: "fetching", pull: "pulling", push: "pushing" };

const frame = (compact: boolean): string => `flex shrink-0 ${compact ? "gap-2" : "gap-3 max-[1040px]:gap-2.5"}`;

/** What one does all day: look, take, give, and commit. */
export function Keys({ repositoryId, snapshot, compact }: { repositoryId: number; snapshot: StatusSnapshot | undefined; compact: boolean }) {
  const remotes = useRemotes(repositoryId).data;
  const refs = useRefs(repositoryId).data?.refs ?? [];
  const pullMode = usePreferences((state) => state.pullMode);
  const operation: NetworkOperation | undefined = useOperations((state) => runningOperations(state.operations, repositoryId).find((entry) => !entry.background));
  const committing: boolean = useIsMutating({ mutationKey: queryKeys.commitMutation(repositoryId) }) > 0;
  const amend: string | null = useUi((state) => state.commitDrafts[repositoryId]?.amend ?? null);
  const fetchedAt: number | null = useLastFetch(repositoryId);
  useMinutes(fetchedAt !== null);

  const branch = snapshot?.branch;
  const known = branch !== undefined && remotes !== undefined;
  const step: NextStep = known ? nextStepFor(branch, remotes, refs) : "fetch";
  const actions = networkActions(repositoryId);
  const busy: boolean = operation !== undefined;
  const push = (): void => {
    if (step === "publish_repository") useUi.getState().setSheet("remotes");
    else if (step === "publish_branch") askGit({ kind: "publish", branch: branch?.head as string });
    else if (step === "sync") void sync(repositoryId, pullMode).catch(ignore);
    else void actions.push({ setUpstream: false, forceWithLease: false }).catch(ignore);
  };

  const fetched: KeyState = snapshot === undefined || remotes === undefined ? { ...WAITING, label: "fetch" } : fetchKey(remotes, fetchedAt);
  const pulled: KeyState = known ? pullKey(step, branch) : { ...WAITING, label: "pull" };
  const pushed: KeyState = known ? pushKey(step, branch) : { ...WAITING, label: "push" };
  const next: KeyState = snapshot === undefined ? { ...WAITING, label: "commit" } : commitKey(snapshot, amend !== null && amend === branch?.oid);

  return (
    <div role="group" aria-label="Remote and commit" className={frame(compact)}>
      <Stoppable operation={operation} compact={compact}>
        <DeviceKey icon={RefreshCw} tone="dark" compact={compact} {...said(fetched)} busy={operation?.kind === "fetch"} disabled={fetched.idle || busy} shortcut="Mod+Shift+F" onClick={() => void actions.fetch(null).catch(ignore)} />
      </Stoppable>
      <DeviceKey icon={ArrowDown} compact={compact} {...said(pulled)} busy={operation?.kind === "pull"} disabled={pulled.idle || busy} shortcut="Mod+Shift+L" onClick={() => void actions.pull(pullMode).catch(ignore)} />
      <DeviceKey icon={ArrowUp} compact={compact} {...said(pushed)} busy={operation?.kind === "push"} disabled={pushed.idle || busy} shortcut="Mod+Shift+U" onClick={push} />
      <DeviceKey icon={Check} tone="accent" compact={compact} {...said(next)} busy={committing} disabled={snapshot === undefined} shortcut="Mod+Enter" onClick={() => useUi.getState().pressCommit()} />
    </div>
  );
}

const said = ({ label, sub, title, lit }: KeyState) => ({ label, sub, title, lit });

/** The first key stops what takes long, as long as Git can be stopped. */
function Stoppable({ operation, compact, children }: { operation: NetworkOperation | undefined; compact: boolean; children: ReactNode }) {
  const id: string | null = operation?.operationId ?? null;
  const [long, setLong] = useState<string | null>(null);
  const [stopped, setStopped] = useState<string | null>(null);
  useEffect(() => {
    if (id === null) return;
    const timer: number = window.setTimeout(() => setLong(id), WORTH_STOPPING_MS);
    return () => window.clearTimeout(timer);
  }, [id]);
  const stopping: boolean = id !== null && stopped === id;
  if (operation === undefined || long !== id || (!operation.cancellable && !stopping)) return children;
  const stop = (): void => {
    setStopped(id);
    void cancelOperation(operation.operationId).catch(() => setStopped(null));
  };
  return <DeviceKey icon={Square} tone="dark" label="stop" sub={stopping ? "stopping" : (DOING[operation.kind] ?? "")} busy compact={compact} disabled={stopping} title={`Stop: ${operation.label}`} onClick={stop} />;
}

/** Draws again every minute, so that "2 min ago" stays true. */
function useMinutes(on: boolean): void {
  const [, tick] = useState<number>(0);
  useEffect(() => {
    if (!on) return;
    const timer: number = window.setInterval(() => tick((count) => count + 1), 60_000);
    return () => window.clearInterval(timer);
  }, [on]);
}

/** Without a repository: the ways to one. */
export function StartKeys({ compact }: { compact: boolean }) {
  const { openFolder } = useRepositoryActions();
  const setForm = useUi((state) => state.setForm);
  return (
    <div role="group" aria-label="Get a repository" className={frame(compact)}>
      <DeviceKey icon={Plus} label="new" sub="repository" title="Make a new repository" shortcut="Mod+N" compact={compact} onClick={() => setForm("create")} />
      <DeviceKey icon={Download} label="clone" sub="from a URL" title="Copy a repository from GitHub or an address" compact={compact} onClick={() => setForm("clone")} />
      <DeviceKey icon={FolderOpen} tone="accent" lit label="open" sub="a folder" title="Open a repository that is on this computer" shortcut="Mod+O" compact={compact} onClick={() => void openFolder()} />
    </div>
  );
}
