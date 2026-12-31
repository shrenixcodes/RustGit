import { useEffect, useRef, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Button } from "../../components/Button";
import { Checkbox } from "../../components/Checkbox";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Dialog, FormDialog } from "../../components/Dialog";
import { Select } from "../../components/Input";
import { Field } from "../../components/Page";
import { ignoreRejection } from "../../services/events";
import { ipc, toIpcError } from "../../services/ipc";
import { networkActions } from "../../services/network";
import { useBranchOperation, type BranchRequest } from "../../services/queries";
import { queryKeys, reloadLog } from "../../services/queryClient";
import type { RefEntry } from "../../services/types";
import { notify } from "../../stores/notices";
import { useUi } from "../../stores/ui";
import { pluralizeFiles } from "../text";
import { BranchNameField, Choices, Failure, OverwriteWarning, Problem, type ActionContext, type Of } from "./ActionDialogs";
import { branchNameFrom, localNameFor } from "./names";

export function SwitchBranch({ repositoryId, action, branch, changed, refs, refsReady, remotes, finish }: ActionContext & { action: Of<"switch"> }) {
  const operation = useBranchOperation(repositoryId);
  const known: RefEntry | undefined = refs.find((ref) => ref.kind !== "tag" && ref.shortName === action.name);
  const remote: boolean = known?.kind === "remote";
  const local: string = remote ? localNameFor(action.name, remotes) : action.name;
  const taken: boolean = remote && (refs.some((ref) => ref.kind === "local" && ref.shortName === local) || (operation.variables?.kind === "checkout" && operation.error?.kind === "branch_exists"));
  const [name, setName] = useState<string>("");
  const [changes, setChanges] = useState<"take" | "leave">("take");
  const refused: string[] | null = operation.error?.kind === "would_overwrite_changes" ? (operation.error.details?.paths ?? []) : null;
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const started = useRef<boolean>(false);
  // Once asked, it stays a question: switching itself changes what the answer depends on.
  const asked = useRef<boolean>(false);
  if (refsReady && (changed > 0 || taken || refused !== null)) asked.current = true;
  const asks: boolean = asked.current;
  const current: string = branch.head ?? "this commit";
  const newName: string = branchNameFrom(name);
  const altTaken: boolean =
    newName !== "" &&
    (refs.some((ref) => ref.kind === "local" && ref.shortName === newName) ||
      (operation.variables?.kind === "create" && operation.variables.name === newName && operation.error?.kind === "branch_exists"));

  const run = (request: BranchRequest, target: string): void => {
    const left: boolean = request.kind === "checkout" && request.stash != null;
    operation.mutate(request, {
      onSuccess: () => {
        finish();
        notify(`Switched to ${target}.${left ? " Your changes are in a stash." : ""}`, {
          action: left ? { label: "Show stashes", run: () => useUi.getState().setSheet("stashes") } : undefined,
        });
      },
    });
  };
  const switchTo = (target: string): void =>
    run({ kind: "checkout", name: target, stash: (changed > 0 && changes === "leave") || refused !== null ? `Changes on ${current}` : null }, target === action.name ? local : target);

  // Without anything at stake there is nothing to ask; wait for refs so remote/local collisions are known.
  useEffect(() => {
    if (!refsReady || asks || started.current) return;
    started.current = true;
    switchTo(action.name);
  });

  if (!refsReady) return null;
  if (!asks) return operation.error === null ? null : <Failure title={`RustGit could not switch to ${local}`} error={operation.error} onClose={finish} />;

  if (taken) {
    return (
      <Dialog title={`You already have a branch named ${local}`} initialFocus={button} busy={operation.isPending} onCancel={finish}>
        <p className="mt-2 text-fg-secondary">Switch to the one you have, or give the branch that follows {action.name} another name.</p>
        <form
          className="mt-4 flex items-start gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (newName !== "" && !altTaken && !operation.isPending) run({ kind: "create", name: newName, startPoint: action.name, checkout: true }, newName);
          }}
        >
          <BranchNameField input={input} value={name} onChange={setName} taken={altTaken} label="Name of the new branch" placeholder={`${local}-2`} className="flex-1" />
          <Button type="submit" disabled={newName === "" || altTaken || operation.isPending} className="mt-6 h-8 shrink-0">
            Create and switch
          </Button>
        </form>
        {operation.error !== null && (operation.variables?.kind === "create" || operation.error.kind !== "branch_exists") && <Problem error={operation.error} />}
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
      <p className="mt-2 mb-3 text-fg-secondary">{changed > 0 ? `You have ${pluralizeFiles(changed, "changed file")} on ${current}.` : `You have uncommitted changes on ${current}.`}</p>
      <Choices
        label="Your changes"
        value={refused === null ? changes : "leave"}
        onChange={setChanges}
        choices={[
          { value: "take", title: `Take them along to ${local}`, text: "They stay in your files. Nothing happens if they do not fit there.", disabled: refused !== null },
          { value: "leave", title: `Leave them on ${current}`, text: "They go into a stash, where you can get them back at any time." },
        ]}
      />
      {refused !== null && <OverwriteWarning title={`Nothing has changed: ${local} has other versions of these files.`} paths={refused} />}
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

export function CreateBranch({ repositoryId, action, changed, refs, finish }: ActionContext & { action: Of<"create"> }) {
  const operation = useBranchOperation(repositoryId);
  const [value, setValue] = useState<string>(action.name ?? "");
  const [checkout, setCheckout] = useState<boolean>(true);
  const input = useRef<HTMLInputElement>(null);
  const name: string = branchNameFrom(value);
  const taken: boolean =
    refs.some((ref) => ref.kind === "local" && ref.shortName === name) || (operation.error?.kind === "branch_exists" && operation.variables?.kind === "create" && operation.variables.name === name);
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
      <p className="text-fg-secondary">
        It starts at {action.from}.{checkout && changed > 0 && ` Your ${pluralizeFiles(changed, "changed file")} come along.`}
      </p>
      <Checkbox checked={checkout} onChange={setCheckout}>
        Switch to it
      </Checkbox>
      {operation.error !== null && operation.error.kind !== "branch_exists" && <Problem error={operation.error} />}
    </FormDialog>
  );
}

export function RenameBranch({ repositoryId, action, refs, finish }: ActionContext & { action: Of<"rename"> }) {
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

/** Recreates a deleted branch after the dialog unmounts, keeping queries consistent via QueryClient. */
async function restoreDeletedBranch(queryClient: QueryClient, repositoryId: number, name: string, upstream: string | null, oid: string): Promise<void> {
  try {
    await ipc.createBranch(repositoryId, name, oid, false);
  } catch (error: unknown) {
    notify(`${name} did not come back: ${toIpcError(error).message}`, { tone: "attention" });
    return;
  }
  const follows: boolean = upstream === null || (await ipc.setUpstream(repositoryId, name, upstream).then(() => true, () => false));
  void queryClient.invalidateQueries({ queryKey: queryKeys.status(repositoryId) });
  void queryClient.invalidateQueries({ queryKey: queryKeys.refs(repositoryId) });
  void queryClient.invalidateQueries({ queryKey: queryKeys.worktrees(repositoryId) });
  void queryClient.invalidateQueries({ queryKey: queryKeys.diffs(repositoryId) });
  void queryClient.invalidateQueries({ queryKey: queryKeys.totals(repositoryId) });
  void reloadLog(queryClient, repositoryId);
  notify(follows ? `${name} is back.` : `${name} is back, but it does not follow ${upstream} any more.`);
}

export function DeleteBranch({ repositoryId, action, branch, refs, finish }: ActionContext & { action: Of<"delete"> }) {
  const queryClient: QueryClient = useQueryClient();
  const operation = useBranchOperation(repositoryId);
  const { name } = action;
  const entry: RefEntry | undefined = refs.find((ref) => ref.kind === "local" && ref.shortName === name);
  const upstream: string | null = entry?.upstream ?? null;
  // Git looks for the commits in the upstream, or in what is checked out.
  const unmerged: boolean = operation.error?.kind === "branch_not_fully_merged";
  const run = (force: boolean): void =>
    operation.mutate(
      { kind: "delete", name, force, was: entry?.oid ?? null },
      {
        onSuccess: () => {
          finish();
          if (entry === undefined) notify(`Deleted ${name}.`);
          else notify(`Deleted ${name}. Its last commit is ${entry.oid.slice(0, 7)}.`, { action: { label: "Undo", run: () => void restoreDeletedBranch(queryClient, repositoryId, name, upstream, entry.oid) } });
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

export function DeleteRemoteBranch({ repositoryId, repositoryName, action, remotes, finish }: ActionContext & { action: Of<"delete_remote"> }) {
  const url: string | null = remotes.find((remote) => remote.name === action.remote)?.fetchUrl ?? null;
  return (
    <ConfirmDialog
      title={`Delete ${action.branch} on ${action.remote}?`}
      confirmLabel={`Delete on ${action.remote}`}
      destructive
      onCancel={finish}
      onConfirm={() => {
        finish();
        networkActions(repositoryId).deleteRemoteBranch(action.remote, action.branch).catch(ignoreRejection);
      }}
    >
      <p>The branch disappears for everyone who uses this remote of {repositoryName}. Your own branches stay.</p>
      {url !== null && <p className="text-sm break-all">{url}</p>}
    </ConfirmDialog>
  );
}

export function TrackBranch({ repositoryId, action, refs, finish }: ActionContext & { action: Of<"track"> }) {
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
