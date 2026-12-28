import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "../../components/Button";
import { Checkbox } from "../../components/Checkbox";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Dialog, FormDialog } from "../../components/Dialog";
import { ErrorNotice } from "../../components/ErrorNotice";
import { Input, Select } from "../../components/Input";
import { Field } from "../../components/Page";
import { toIpcError, type IpcError } from "../../services/ipc";
import { networkActions, sync } from "../../services/network";
import { useBranchOperation, useRefs, useRepositories, useRepositoryStatus, type BranchOutcome, type BranchRequest } from "../../services/queries";
import { useRemotes } from "../../services/repositoryQueries";
import type { BranchStatus, PullMode, RefEntry, Remote } from "../../services/types";
import { useGitAction, type GitAction } from "../../stores/gitAction";
import { notify } from "../../stores/notices";
import { usePreferences } from "../../stores/preferences";
import { useUi } from "../../stores/ui";
import { branchNameFrom, localNameFor } from "./names";
import { reportIntegration, type IntegrationRequest } from "./outcome";

type Of<K extends GitAction["kind"]> = Extract<GitAction, { kind: K }>;

/** What every dialog needs to know about the repository. */
interface Context {
  repositoryId: number;
  repositoryName: string;
  branch: BranchStatus;
  /** Files with uncommitted changes. */
  changed: number;
  refs: readonly RefEntry[];
  remotes: readonly Remote[];
  finish: () => void;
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
  const context: Context = {
    repositoryId,
    repositoryName: repositories.data?.find((entry) => entry.id === repositoryId)?.name ?? "this repository",
    branch: status.data.branch,
    changed: status.data.files.length,
    refs: refs.data?.refs ?? [],
    remotes: remotes.data ?? [],
    finish,
  };
  switch (action.kind) {
    case "switch":
      return <SwitchBranch {...context} action={action} />;
    case "create":
      return <CreateBranch {...context} action={action} />;
    case "rename":
      return <RenameBranch {...context} action={action} />;
    case "delete":
      return <DeleteBranch {...context} action={action} />;
    case "delete_remote":
      return <DeleteRemoteBranch {...context} action={action} />;
    case "track":
      return <TrackBranch {...context} action={action} />;
    case "merge":
    case "rebase":
    case "cherry_pick":
    case "revert":
      return <Integrate {...context} action={action} />;
    case "publish":
      return <PublishBranch {...context} action={action} />;
    case "force_push":
      return <ForcePush {...context} />;
    case "integrate":
      return <JoinDiverged {...context} action={action} />;
  }
}

const files = (count: number): string => (count === 1 ? "1 changed file" : `${count.toLocaleString("en")} changed files`);
/** A failure to start is told by the network service itself. */
const ignore = (): void => {};

/** Choices with an explanation each, for a question with more than one good answer. */
function Choices<T extends string>({ label, value, onChange, choices }: { label: string; value: T; onChange: (value: T) => void; choices: ReadonlyArray<{ value: T; title: string; text: ReactNode; disabled?: boolean }> }) {
  const name: string = useId();
  return (
    <div role="radiogroup" aria-label={label} className="space-y-1">
      {choices.map((choice) => (
        <label key={choice.value} className={`-mx-2 flex gap-3 rounded-lg px-2 py-2 transition-colors ${choice.disabled === true ? "text-fg-muted" : "hover:bg-hover"}`}>
          <input type="radio" name={name} value={choice.value} checked={value === choice.value} disabled={choice.disabled} onChange={() => onChange(choice.value)} className="mt-0.5 size-4 shrink-0" />
          <span>
            <span className="block font-semibold">{choice.title}</span>
            <span className={choice.disabled === true ? "" : "text-fg-secondary"}>{choice.text}</span>
          </span>
        </label>
      ))}
    </div>
  );
}

/** Something that ran at once and failed. */
function Failure({ title, error, onClose }: { title: string; error: IpcError; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  return (
    <Dialog title={title} initialFocus={close} busy={false} onCancel={onClose}>
      <div className="mt-3">
        <ErrorNotice title="Git's answer" error={error} />
      </div>
      <div className="mt-5 flex justify-end">
        <Button ref={close} onClick={onClose}>
          Close
        </Button>
      </div>
    </Dialog>
  );
}

function SwitchBranch({ repositoryId, action, branch, changed, refs, remotes, finish }: Context & { action: Of<"switch"> }) {
  const operation = useBranchOperation(repositoryId);
  const known: RefEntry | undefined = refs.find((ref) => ref.kind !== "tag" && ref.shortName === action.name);
  const remote: boolean = known?.kind === "remote";
  const local: string = remote ? localNameFor(action.name, remotes) : action.name;
  const taken: boolean = remote && (refs.some((ref) => ref.kind === "local" && ref.shortName === local) || operation.error?.kind === "branch_exists");
  const [name, setName] = useState<string>("");
  const [changes, setChanges] = useState<"take" | "leave">("take");
  const refused: string[] | null = operation.error?.kind === "would_overwrite_changes" ? (operation.error.details?.paths ?? []) : null;
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const started = useRef<boolean>(false);
  // Once asked, it stays a question: switching itself changes what the answer depends on.
  const asked = useRef<boolean>(false);
  if (changed > 0 || taken) asked.current = true;
  const asks: boolean = asked.current;
  const current: string = branch.head ?? "this commit";
  const newName: string = branchNameFrom(name);

  const run = (request: BranchRequest, target: string): void => {
    const left: boolean = request.kind === "checkout" && request.stash != null;
    operation.mutate(request, {
      onSuccess: () => {
        finish();
        notify(`Switched to ${target}.${left ? ` Your changes are in a stash.` : ""}`, {
          action: left ? { label: "Show stashes", run: () => useUi.getState().setSheet("stashes") } : undefined,
        });
      },
    });
  };
  const switchTo = (target: string): void =>
    run({ kind: "checkout", name: target, stash: changed > 0 && (changes === "leave" || refused !== null) ? `Changes on ${current}` : null }, target === action.name ? local : target);

  // Without anything at stake there is nothing to ask.
  useEffect(() => {
    if (asks || started.current) return;
    started.current = true;
    switchTo(action.name);
  });

  if (!asks) return operation.error === null ? null : <Failure title={`RustGit could not switch to ${local}`} error={operation.error} onClose={finish} />;

  if (taken) {
    return (
      <Dialog title={`You already have a branch named ${local}`} initialFocus={button} busy={operation.isPending} onCancel={finish}>
        <p className="mt-2 text-fg-secondary">Switch to the one you have, or give the branch that follows {action.name} another name.</p>
        <form
          className="mt-4 flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (newName !== "") run({ kind: "create", name: newName, startPoint: action.name, checkout: true }, newName);
          }}
        >
          <Input ref={input} aria-label="Name of the new branch" value={name} onChange={(event) => setName(event.target.value)} placeholder={`${local}-2`} className="flex-1" />
          <Button type="submit" disabled={newName === "" || operation.isPending}>
            Create and switch
          </Button>
        </form>
        {operation.error !== null && operation.error.kind !== "branch_exists" && <Problem error={operation.error} />}
        <div className="mt-6 flex justify-end gap-2">
          <Button onClick={finish} disabled={operation.isPending}>
            Cancel
          </Button>
          <Button ref={button} variant="primary" disabled={operation.isPending || local === branch.head} onClick={() => run({ kind: "checkout", name: local, stash: null }, local)}>
            Switch to {local}
          </Button>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog title={`Switch to ${local}?`} initialFocus={button} busy={operation.isPending} onCancel={finish}>
      <p className="mt-2 mb-3 text-fg-secondary">You have {files(changed)} on {current}.</p>
      <Choices
        label="Your changes"
        value={refused === null ? changes : "leave"}
        onChange={setChanges}
        choices={[
          { value: "take", title: `Take them along to ${local}`, text: "They stay in your files. Nothing happens if they do not fit there.", disabled: refused !== null },
          { value: "leave", title: `Leave them on ${current}`, text: "They go into a stash, where you can get them back at any time." },
        ]}
      />
      {refused !== null && (
        <div role="alert" className="mt-3 rounded-xl bg-del px-4 py-3">
          <p className="font-semibold text-del-ink">Nothing has changed: {local} has other versions of these files.</p>
          <p data-selectable className="rg-code mt-1 max-h-32 overflow-y-auto break-words whitespace-pre-wrap text-fg-secondary">{refused.join("\n")}</p>
        </div>
      )}
      {operation.error !== null && refused === null && <Problem error={operation.error} />}
      <div className="mt-6 flex justify-end gap-2">
        <Button onClick={finish} disabled={operation.isPending}>
          Cancel
        </Button>
        <Button ref={button} variant="primary" disabled={operation.isPending} onClick={() => switchTo(action.name)}>
          {changes === "leave" || refused !== null ? "Stash and switch" : "Switch"}
        </Button>
      </div>
    </Dialog>
  );
}

/** What went wrong, inside the dialog that caused it. */
function Problem({ error }: { error: IpcError }) {
  return (
    <div className="mt-4">
      <ErrorNotice title="Git did not do it" error={error} />
    </div>
  );
}

/** Name of a branch, and what it becomes when Git would not take it as typed. */
function BranchNameField({ input, value, onChange, taken }: { input: React.RefObject<HTMLInputElement | null>; value: string; onChange: (value: string) => void; taken: boolean }) {
  const name: string = branchNameFrom(value);
  return (
    <Field label="Name" hint={name !== "" && name !== value ? `It will be called ${name}.` : ""} problem={taken ? `There is already a branch named ${name}.` : null}>
      <Input ref={input} value={value} onChange={(event) => onChange(event.target.value)} spellCheck={false} autoComplete="off" />
    </Field>
  );
}

function CreateBranch({ repositoryId, action, changed, refs, finish }: Context & { action: Of<"create"> }) {
  const operation = useBranchOperation(repositoryId);
  const [value, setValue] = useState<string>(action.name ?? "");
  const [checkout, setCheckout] = useState<boolean>(true);
  const input = useRef<HTMLInputElement>(null);
  const name: string = branchNameFrom(value);
  const taken: boolean = refs.some((ref) => ref.kind === "local" && ref.shortName === name) || (operation.error?.kind === "branch_exists" && operation.variables?.kind === "create" && operation.variables.name === name);
  return (
    <FormDialog
      title="New branch"
      submitLabel={checkout ? "Create and switch" : "Create branch"}
      ready={name !== "" && !taken}
      busy={operation.isPending}
      initialFocus={input}
      onCancel={finish}
      onSubmit={() =>
        operation.mutate(
          { kind: "create", name, startPoint: action.startPoint, checkout },
          {
            onSuccess: () => {
              finish();
              notify(checkout ? `Created ${name} and switched to it.` : `Created ${name}.`);
            },
          },
        )
      }
    >
      <BranchNameField input={input} value={value} onChange={setValue} taken={taken} />
      <p className="text-fg-secondary">It starts at {action.from}.{checkout && changed > 0 && ` Your ${files(changed)} come along.`}</p>
      <Checkbox checked={checkout} onChange={setCheckout}>
        Switch to it
      </Checkbox>
      {operation.error !== null && operation.error.kind !== "branch_exists" && <Problem error={operation.error} />}
    </FormDialog>
  );
}

function RenameBranch({ repositoryId, action, refs, finish }: Context & { action: Of<"rename"> }) {
  const operation = useBranchOperation(repositoryId);
  const [value, setValue] = useState<string>(action.name);
  const input = useRef<HTMLInputElement>(null);
  const name: string = branchNameFrom(value);
  const taken: boolean = name !== action.name && refs.some((ref) => ref.kind === "local" && ref.shortName === name);
  const upstream: string | null = refs.find((ref) => ref.kind === "local" && ref.shortName === action.name)?.upstream ?? null;
  return (
    <FormDialog
      title={`Rename ${action.name}`}
      submitLabel="Rename"
      ready={name !== "" && name !== action.name && !taken}
      busy={operation.isPending}
      initialFocus={input}
      onCancel={finish}
      onSubmit={() =>
        operation.mutate(
          { kind: "rename", from: action.name, to: name },
          {
            onSuccess: () => {
              finish();
              notify(`Renamed ${action.name} to ${name}.`);
            },
          },
        )
      }
    >
      <BranchNameField input={input} value={value} onChange={setValue} taken={taken} />
      {upstream !== null && <p className="text-fg-secondary">{upstream} keeps its name.</p>}
      {operation.error !== null && <Problem error={operation.error} />}
    </FormDialog>
  );
}

function DeleteBranch({ repositoryId, action, branch, refs, finish }: Context & { action: Of<"delete"> }) {
  const operation = useBranchOperation(repositoryId);
  const { name } = action;
  const entry: RefEntry | undefined = refs.find((ref) => ref.kind === "local" && ref.shortName === name);
  const upstream: string | null = entry?.upstream ?? null;
  // Git looks for the commits in the upstream, or in what is checked out.
  const unmerged: boolean = operation.error?.kind === "branch_not_fully_merged";
  /** The message that offers this outlives the dialog. */
  const bringBack = async (oid: string): Promise<void> => {
    try {
      await operation.mutateAsync({ kind: "create", name, startPoint: oid, checkout: false });
    } catch (error: unknown) {
      notify(`${name} did not come back: ${toIpcError(error).message}`, { tone: "attention" });
      return;
    }
    const follows: boolean = upstream === null || (await operation.mutateAsync({ kind: "set_upstream", name, upstream }).then(() => true, () => false));
    notify(follows ? `${name} is back.` : `${name} is back, but it does not follow ${upstream} any more.`);
  };
  const run = (force: boolean): void =>
    operation.mutate(
      { kind: "delete", name, force, was: entry?.oid ?? null },
      {
        onSuccess: () => {
          finish();
          if (entry === undefined) notify(`Deleted ${name}.`);
          else notify(`Deleted ${name}. Its last commit is ${entry.oid.slice(0, 7)}.`, { action: { label: "Undo", run: () => void bringBack(entry.oid) } });
        },
      },
    );
  return (
    <ConfirmDialog
      key={String(unmerged)}
      title={unmerged ? `Delete ${action.name} anyway?` : `Delete the branch ${action.name}?`}
      confirmLabel={unmerged ? "Delete anyway" : "Delete branch"}
      destructive
      busy={operation.isPending}
      onCancel={finish}
      onConfirm={() => run(unmerged)}
    >
      {unmerged ? (
        <p>
          It has commits that are not in {upstream ?? branch.head ?? "the current commit"}. If no other branch has them, they are hard to find again after this, and Git removes them after a few weeks.
        </p>
      ) : (
        <p>{upstream === null ? "It exists only in this repository." : `This removes it here. ${upstream} stays.`}</p>
      )}
      {operation.error !== null && !unmerged && <Problem error={operation.error} />}
    </ConfirmDialog>
  );
}

function DeleteRemoteBranch({ repositoryId, repositoryName, action, remotes, finish }: Context & { action: Of<"delete_remote"> }) {
  const url: string | null = remotes.find((remote) => remote.name === action.remote)?.fetchUrl ?? null;
  return (
    <ConfirmDialog
      title={`Delete ${action.branch} on ${action.remote}?`}
      confirmLabel={`Delete on ${action.remote}`}
      destructive
      onCancel={finish}
      onConfirm={() => {
        finish();
        networkActions(repositoryId).deleteRemoteBranch(action.remote, action.branch).catch(ignore);
      }}
    >
      <p>The branch disappears for everyone who uses this remote of {repositoryName}. Your own branches stay.</p>
      {url !== null && <p className="text-sm break-all">{url}</p>}
    </ConfirmDialog>
  );
}

function TrackBranch({ repositoryId, action, refs, finish }: Context & { action: Of<"track"> }) {
  const operation = useBranchOperation(repositoryId);
  const names: string[] = refs.filter((ref) => ref.kind === "remote" && !ref.shortName.endsWith("/HEAD")).map((ref) => ref.shortName);
  const before: string | null = refs.find((ref) => ref.kind === "local" && ref.shortName === action.name)?.upstream ?? null;
  const [upstream, setUpstream] = useState<string>(before ?? names.find((name) => name.endsWith(`/${action.name}`)) ?? "");
  const select = useRef<HTMLSelectElement>(null);
  return (
    <FormDialog
      title={`Upstream of ${action.name}`}
      submitLabel="Save"
      ready={upstream !== (before ?? "")}
      busy={operation.isPending}
      initialFocus={select}
      onCancel={finish}
      onSubmit={() =>
        operation.mutate(
          { kind: "set_upstream", name: action.name, upstream: upstream === "" ? null : upstream },
          {
            onSuccess: () => {
              finish();
              notify(upstream === "" ? `${action.name} follows no remote branch now.` : `${action.name} follows ${upstream} now.`);
            },
          },
        )
      }
    >
      <Field label="Remote branch" hint="Pull and push use this branch.">
        <Select ref={select} value={upstream} onChange={(event) => setUpstream(event.target.value)}>
          <option value="">None</option>
          {names.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </Select>
      </Field>
      {operation.error !== null && <Problem error={operation.error} />}
    </FormDialog>
  );
}

function Integrate({ repositoryId, action, branch, finish }: Context & { action: Of<"merge" | "rebase" | "cherry_pick" | "revert"> }) {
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
        <div role="alert" className="mt-3 rounded-xl bg-del px-4 py-3 text-fg">
          {/* Without names, Git means everything that is staged. */}
          <p className="font-semibold text-del-ink">Nothing has changed: your {inTheWay.length === 0 ? "staged changes" : "uncommitted changes in these files"} are in the way.</p>
          {inTheWay.length > 0 && <p data-selectable className="rg-code mt-1 max-h-32 overflow-y-auto break-words whitespace-pre-wrap text-fg-secondary">{inTheWay.join("\n")}</p>}
          <p className="mt-1">Commit or stash them first.</p>
        </div>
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
      return { title: `Cherry-pick onto ${current}?`, text: <>Adds a new commit to {current} with the changes of <b className="font-semibold text-fg">{action.summary}</b>.</>, label: "Cherry-pick" };
    case "revert":
      return { title: `Revert ${action.oid.slice(0, 7)}?`, text: <>Adds a new commit to {current} that undoes <b className="font-semibold text-fg">{action.summary}</b>. The commit itself stays in the history.</>, label: "Revert" };
  }
}

function PublishBranch({ repositoryId, action, remotes, finish }: Context & { action: Of<"publish"> }) {
  const [remote, setRemote] = useState<string>(remotes.find((entry) => entry.name === "origin")?.name ?? remotes[0]?.name ?? "");
  const select = useRef<HTMLSelectElement>(null);
  const started = useRef<boolean>(false);
  const publish = (name: string): void => {
    finish();
    networkActions(repositoryId).push({ remote: name, branch: action.branch, setUpstream: true, forceWithLease: false }).catch(ignore);
  };
  useEffect(() => {
    if (started.current || remotes.length > 1) return;
    started.current = true;
    if (remotes[0] !== undefined) publish(remotes[0].name);
    else {
      finish();
      useUi.getState().setSheet("remotes");
    }
  });
  if (remotes.length < 2) return null;
  return (
    <FormDialog title={`Publish ${action.branch}`} submitLabel="Publish" ready={remote !== ""} initialFocus={select} onCancel={finish} onSubmit={() => publish(remote)}>
      <Field label="Remote" hint="From then on, pull and push use the branch there.">
        <Select ref={select} value={remote} onChange={(event) => setRemote(event.target.value)}>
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

function ForcePush({ repositoryId, repositoryName, branch, finish }: Context) {
  return (
    <ConfirmDialog
      title={`Force push ${branch.head ?? "the branch"} of ${repositoryName}?`}
      confirmLabel="Force push"
      destructive
      onCancel={finish}
      onConfirm={() => {
        finish();
        networkActions(repositoryId).push({ setUpstream: false, forceWithLease: true }).catch(ignore);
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

function JoinDiverged({ repositoryId, action, branch, finish }: Context & { action: Of<"integrate"> }) {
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
            (action.thenPush ? sync(repositoryId, mode) : networkActions(repositoryId).pull(mode)).catch(ignore);
          }}
        >
          {mode === "merge" ? "Merge" : "Rebase"}
          {action.thenPush && " and push"}
        </Button>
      </div>
    </Dialog>
  );
}
