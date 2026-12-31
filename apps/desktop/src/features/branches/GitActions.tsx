import { useEffect } from "react";
import { useRefs, useRepositories, useRepositoryStatus } from "../../services/queries";
import { useRemotes } from "../../services/repositoryQueries";
import { useGitAction, type GitAction } from "../../stores/gitAction";
import type { ActionContext } from "./ActionDialogs";
import { CreateBranch, DeleteBranch, DeleteRemoteBranch, RenameBranch, SwitchBranch, TrackBranch } from "./BranchActionDialogs";
import { ForcePush, Integrate, JoinDiverged, PublishBranch } from "./IntegrationActionDialogs";

const actionIds: WeakMap<GitAction, number> = new WeakMap();
let nextActionId = 1;

/** Assigns a unique React key per action object so consecutive dialogs never reuse stale state. */
function actionKey(action: GitAction): string {
  let id: number | undefined = actionIds.get(action);
  if (id === undefined) {
    id = nextActionId++;
    actionIds.set(action, id);
  }
  return `${action.kind}:${id}`;
}

/** Answers, runs and reports what was asked for with `askGit`. Mounted once per open repository. */
export function GitActions({ repositoryId }: { repositoryId: number }) {
  const action: GitAction | null = useGitAction((state) => state.action);
  const finish = useGitAction((state) => state.finish);
  const status = useRepositoryStatus(repositoryId);
  const refs = useRefs(repositoryId);
  const remotes = useRemotes(repositoryId);
  const repositories = useRepositories();
  // Nothing that was asked for in one repository goes on in another.
  useEffect(() => finish, [finish]);

  if (action === null || status.data === undefined) return null;
  const key: string = actionKey(action);
  const context: ActionContext = {
    repositoryId,
    repositoryName: repositories.data?.find((entry) => entry.id === repositoryId)?.name ?? "this repository",
    branch: status.data.branch,
    changed: status.data.files.length,
    refs: refs.data?.refs ?? [],
    refsReady: refs.data !== undefined,
    remotes: remotes.data ?? [],
    remotesReady: remotes.data !== undefined,
    finish,
  };
  switch (action.kind) {
    case "switch":
      return <SwitchBranch key={key} {...context} action={action} />;
    case "create":
      return <CreateBranch key={key} {...context} action={action} />;
    case "rename":
      return <RenameBranch key={key} {...context} action={action} />;
    case "delete":
      return <DeleteBranch key={key} {...context} action={action} />;
    case "delete_remote":
      return <DeleteRemoteBranch key={key} {...context} action={action} />;
    case "track":
      return <TrackBranch key={key} {...context} action={action} />;
    case "merge":
    case "rebase":
    case "cherry_pick":
    case "revert":
      return <Integrate key={key} {...context} action={action} />;
    case "publish":
      return <PublishBranch key={key} {...context} action={action} />;
    case "force_push":
      return <ForcePush key={key} {...context} />;
    case "integrate":
      return <JoinDiverged key={key} {...context} action={action} />;
  }
}
