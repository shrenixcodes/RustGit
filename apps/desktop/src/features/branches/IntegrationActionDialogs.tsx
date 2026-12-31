import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../../components/Button";
import { Checkbox } from "../../components/Checkbox";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Dialog, FormDialog } from "../../components/Dialog";
import { Select } from "../../components/Input";
import { Field } from "../../components/Page";
import { ignoreRejection } from "../../services/events";
import { networkActions, sync } from "../../services/network";
import { useBranchOperation, type BranchOutcome, type BranchRequest } from "../../services/queries";
import type { PullMode } from "../../services/types";
import { usePreferences } from "../../stores/preferences";
import { useUi } from "../../stores/ui";
import { Choices, OverwriteWarning, Problem, type ActionContext, type Of } from "./ActionDialogs";
import { reportIntegration, type IntegrationRequest } from "./outcome";

export function Integrate({ repositoryId, action, branch, finish }: ActionContext & { action: Of<"merge" | "rebase" | "cherry_pick" | "revert"> }) {
  const operation = useBranchOperation(repositoryId);
  const current: string = branch.head ?? "the current commit";
  const request: IntegrationRequest & BranchRequest = action.kind === "merge" || action.kind === "rebase" ? action : { kind: action.kind, oid: action.oid };
  const { title, text, label } = questionFor(action, current, branch.upstream);
  const inTheWay: string[] = operation.error?.details?.paths ?? [];
  return (
    <ConfirmDialog
      title={title}
      confirmLabel={label}
      busy={operation.isPending}
      onCancel={finish}
      onConfirm={() =>
        operation.mutate(request, {
          onSuccess: (outcome: BranchOutcome) => {
            finish();
            if (outcome.kind === "integration") reportIntegration(request, outcome.result, branch.head);
          },
        })
      }
    >
      <p>{text}</p>
      {operation.error?.kind === "would_overwrite_changes" ? (
        <OverwriteWarning
          title={`Nothing has changed: your ${inTheWay.length === 0 ? "staged changes" : "uncommitted changes in these files"} are in the way.`}
          paths={inTheWay}
          hint="Commit or stash them first."
        />
      ) : (
        operation.error !== null && <Problem error={operation.error} />
      )}
    </ConfirmDialog>
  );
}

function questionFor(action: Of<"merge" | "rebase" | "cherry_pick" | "revert">, current: string, upstream: string | null): { title: string; text: ReactNode; label: string } {
  switch (action.kind) {
    case "merge":
      return {
        title: `Merge ${action.source} into ${current}?`,
        text: `Adds the commits of ${action.source} to ${current}. If both have commits of their own, a merge commit joins them.`,
        label: "Merge",
      };
    case "rebase":
      return {
        title: `Rebase ${current} onto ${action.onto}?`,
        text: `Places the commits that only ${current} has on top of ${action.onto}. They get new ids${upstream === null ? "." : `, so ${upstream} has to be replaced with a force push afterwards if they are already there.`}`,
        label: "Rebase",
      };
    case "cherry_pick":
      return {
        title: `Cherry-pick onto ${current}?`,
        text: (
          <>
            Adds a new commit to {current} with the changes of <b className="font-semibold text-fg">{action.summary}</b>.
          </>
        ),
        label: "Cherry-pick",
      };
    case "revert":
      return {
        title: `Revert ${action.oid.slice(0, 7)}?`,
        text: (
          <>
            Adds a new commit to {current} that undoes <b className="font-semibold text-fg">{action.summary}</b>. The commit itself stays in the history.
          </>
        ),
        label: "Revert",
      };
  }
}

export function PublishBranch({ repositoryId, action, remotes, remotesReady, finish }: ActionContext & { action: Of<"publish"> }) {
  const [remote, setRemote] = useState<string>("");
  const select = useRef<HTMLSelectElement>(null);
  const started = useRef<boolean>(false);
  const selected: string = remote || remotes.find((entry) => entry.name === "origin")?.name || remotes[0]?.name || "";
  const publish = (name: string): void => {
    finish();
    networkActions(repositoryId).push({ remote: name, branch: action.branch, setUpstream: true, forceWithLease: false }).catch(ignoreRejection);
  };
  useEffect(() => {
    if (!remotesReady || started.current || remotes.length > 1) return;
    started.current = true;
    if (remotes[0] !== undefined) publish(remotes[0].name);
    else {
      finish();
      useUi.getState().setSheet("remotes");
    }
  });
  if (!remotesReady || remotes.length < 2) return null;
  return (
    <FormDialog title={`Publish ${action.branch}`} submitLabel="Publish" ready={selected !== ""} initialFocus={select} onCancel={finish} onSubmit={() => publish(selected)}>
      <Field label="Remote" hint="From then on, pull and push use the branch there.">
        <Select ref={select} value={selected} onChange={(event) => setRemote(event.target.value)}>
          {remotes.map((entry) => (
            <option key={entry.name} value={entry.name}>
              {entry.name}
              {entry.fetchUrl === null ? "" : ` (${entry.fetchUrl})`}
            </option>
          ))}
        </Select>
      </Field>
    </FormDialog>
  );
}

export function ForcePush({ repositoryId, repositoryName, branch, finish }: ActionContext) {
  return (
    <ConfirmDialog
      title={`Force push ${branch.head ?? "the branch"} of ${repositoryName}?`}
      confirmLabel="Force push"
      destructive
      onCancel={finish}
      onConfirm={() => {
        finish();
        networkActions(repositoryId).push({ setUpstream: false, forceWithLease: true }).catch(ignoreRejection);
      }}
    >
      <p>
        Replaces {branch.upstream ?? "the branch on the remote"} with yours.
        {branch.behind > 0 && ` ${branch.behind === 1 ? "1 commit that is" : `${branch.behind} commits that are`} only there will be gone from the branch.`}
      </p>
      <p>Git refuses if anyone has pushed something that you have not fetched and looked at yet.</p>
    </ConfirmDialog>
  );
}

export function JoinDiverged({ repositoryId, action, branch, finish }: ActionContext & { action: Of<"integrate"> }) {
  const [mode, setMode] = useState<Exclude<PullMode, "ff_only">>("merge");
  const [always, setAlways] = useState<boolean>(false);
  const setPullMode = usePreferences((state) => state.setPullMode);
  const button = useRef<HTMLButtonElement>(null);
  const commits = (count: number): string => (count === 1 ? "1 commit" : `${count} commits`);
  const upstream: string = branch.upstream ?? "the remote branch";
  return (
    <Dialog title={`${branch.head ?? "Your branch"} and ${upstream} both have new commits`} initialFocus={button} busy={false} onCancel={finish}>
      <p className="mt-2 mb-3 text-fg-secondary">
        {branch.ahead > 0 && branch.behind > 0 ? `You have ${commits(branch.ahead)} that ${upstream} does not have, and it has ${commits(branch.behind)} that you do not have.` : "Each has commits that the other one does not have."}
      </p>
      <Choices
        label="How to join them"
        value={mode}
        onChange={setMode}
        choices={[
          { value: "merge", title: "Merge", text: "Keeps both lines as they are and joins them with a merge commit." },
          { value: "rebase", title: "Rebase", text: "Places your commits on top of theirs, in one line. Your commits get new ids." },
        ]}
      />
      <Checkbox checked={always} onChange={setAlways} className="mt-2">
        Always do it this way
      </Checkbox>
      <div className="mt-6 flex justify-end gap-2">
        <Button onClick={finish}>Cancel</Button>
        <Button
          ref={button}
          variant="primary"
          onClick={() => {
            finish();
            if (always) setPullMode(mode);
            (action.thenPush ? sync(repositoryId, mode) : networkActions(repositoryId).pull(mode)).catch(ignoreRejection);
          }}
        >
          {mode === "merge" ? "Merge" : "Rebase"}
          {action.thenPush && " and push"}
        </Button>
      </div>
    </Dialog>
  );
}
