import { useState, type FormEvent } from "react";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { CopyButton } from "../../components/CopyButton";
import { EmptyState } from "../../components/EmptyState";
import { ErrorNotice } from "../../components/ErrorNotice";
import { Input } from "../../components/Input";
import { Field, Page, Section } from "../../components/Page";
import { networkActions, whenFinished } from "../../services/network";
import { useRepositories } from "../../services/queries";
import { useRemoteOperation, useRemotes, type RemoteRequest } from "../../services/repositoryQueries";
import type { Remote } from "../../services/types";
import { notify } from "../../stores/notices";
import { runningOperations, useOperations } from "../../stores/operations";
import { useWorkspace } from "../../stores/workspace";
import { PublishToGithub } from "./PublishToGithub";

/** The repository's remotes: add, change addresses, remove, fetch one. Addresses come back from the backend with credentials redacted. */
export function RemotesView() {
  const repositoryId: number | null = useWorkspace((state) => state.activeRepositoryId);
  if (repositoryId === null) return <Page title="Remotes" note="Open a repository to see where it is fetched from and pushed to." />;
  return (
    <Page title="Remotes" note="Where this repository is fetched from and pushed to.">
      <RemotesList repositoryId={repositoryId} />
    </Page>
  );
}

interface Edited {
  name: string;
  push: boolean;
  url: string;
}

function RemotesList({ repositoryId }: { repositoryId: number }) {
  const remotes = useRemotes(repositoryId);
  const operation = useRemoteOperation(repositoryId);
  const repository = useRepositories().data?.find((entry) => entry.id === repositoryId);
  const running = useOperations((state) => state.operations);
  const anyFetching: boolean = runningOperations(running, repositoryId).some((op) => op.kind === "fetch");
  const [fetchingRemote, setFetchingRemote] = useState<string | null>(null);
  const [editing, setEditing] = useState<Edited | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [name, setName] = useState<string>("");
  const [url, setUrl] = useState<string>("");
  // A blank name uses the suggestion shown as the placeholder.
  const suggestedName: string = remotes.data?.length === 0 ? "origin" : "upstream";
  const folder: string = (repository?.path ?? "").replace(/[/\\]+$/, "").split(/[/\\]/).pop() ?? "";

  const run = (request: RemoteRequest, message: string, after?: () => void): void =>
    operation.mutate(request, {
      onSuccess: () => {
        after?.();
        notify(message);
      },
    });
  const add = (event: FormEvent): void => {
    event.preventDefault();
    const remoteName: string = name.trim() || suggestedName;
    run({ kind: "add", name: remoteName, url: url.trim() }, `Added remote ${remoteName}.`, () => {
      setName("");
      setUrl("");
    });
  };
  const save = (event: FormEvent): void => {
    event.preventDefault();
    if (editing !== null) {
      run(
        { kind: "set_url", name: editing.name, url: editing.url.trim(), push: editing.push },
        `Updated ${editing.push ? "push" : "fetch"} address for ${editing.name}.`,
        () => setEditing(null),
      );
    }
  };
  const startFetch = async (remoteName: string): Promise<void> => {
    setFetchingRemote(remoteName);
    try {
      const opId: string = await networkActions(repositoryId).fetch(remoteName);
      await whenFinished(opId);
    } catch {
      // Network service surfaces errors via notices and activity.
    } finally {
      setFetchingRemote((current) => (current === remoteName ? null : current));
    }
  };
  const cancelEdit = (): void => {
    operation.reset();
    setEditing(null);
  };

  const address = (remote: Remote, push: boolean, label: string, value: string | null) =>
    editing?.name === remote.name && editing.push === push ? (
      <div className="space-y-2">
        <form onSubmit={save} className="flex min-h-9 items-center gap-2">
          <Input
            autoFocus
            aria-label={`${push ? "Push" : "Fetch"} address of ${remote.name}`}
            value={editing.url}
            spellCheck={false}
            onChange={(event) => setEditing({ ...editing, url: event.target.value })}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              // Only the change is given up, not the page.
              event.preventDefault();
              event.stopPropagation();
              cancelEdit();
            }}
            className="flex-1"
          />
          <Button type="submit" variant="primary" disabled={editing.url.trim() === "" || operation.isPending} className="h-8">
            Save
          </Button>
          <Button onClick={cancelEdit} className="h-8">
            Cancel
          </Button>
        </form>
        {operation.error !== null && <ErrorNotice title="Could not update the address" error={operation.error} />}
      </div>
    ) : (
      <div className="flex min-h-9 items-center gap-1">
        <span className="w-24 shrink-0 text-fg-muted">{label}</span>
        <span data-selectable className={`min-w-0 py-1.5 break-all ${value === null ? "text-fg-muted" : "rg-code"}`}>
          {value ?? "not set"}
        </span>
        {value !== null && <CopyButton value={value} label={`Copy the ${push ? "push" : "fetch"} address`} />}
        <Button
          variant="text"
          aria-label={`Change the ${push ? "push" : "fetch"} address of ${remote.name}`}
          onClick={() => {
            operation.reset();
            setEditing({ name: remote.name, push, url: value ?? "" });
          }}
        >
          Change…
        </Button>
      </div>
    );

  return (
    <>
      {remotes.isPending && <p className="rg-late text-fg-muted">Reading the remotes…</p>}
      {remotes.isError && <ErrorNotice title="Could not read the remotes" error={remotes.error} />}
      {remotes.data?.length === 0 && (
        <EmptyState title="No remotes yet" description="This repository has no remote yet: it exists only on this computer." className="px-0 py-4" />
      )}

      {remotes.data?.map((remote) => {
        const busy: boolean = fetchingRemote === remote.name;
        const apart: boolean = remote.pushUrl !== null && remote.pushUrl !== remote.fetchUrl;
        const addsPush: boolean = editing?.name === remote.name && editing.push;
        return (
          <Section
            key={remote.name}
            title={remote.name}
            action={
              <>
                <Button variant="text" aria-label={`Fetch ${remote.name}`} disabled={anyFetching || fetchingRemote !== null} onClick={() => void startFetch(remote.name)}>
                  {busy ? "Fetching…" : "Fetch"}
                </Button>
                <Button
                  variant="danger-text"
                  aria-label={`Remove ${remote.name}…`}
                  disabled={operation.isPending}
                  onClick={() => {
                    operation.reset();
                    setRemoving(remote.name);
                  }}
                >
                  Remove…
                </Button>
              </>
            }
          >
            {address(remote, false, apart || addsPush ? "Fetch from" : "Address", remote.fetchUrl)}
            {apart || addsPush ? (
              address(remote, true, "Push to", remote.pushUrl)
            ) : (
              <Button
                variant="text"
                onClick={() => {
                  operation.reset();
                  setEditing({ name: remote.name, push: true, url: remote.fetchUrl ?? "" });
                }}
                className="-ml-2"
              >
                Push somewhere else…
              </Button>
            )}
          </Section>
        );
      })}

      <PublishToGithub repositoryId={repositoryId} defaultName={folder} />

      <Section title="Add a remote">
        <form onSubmit={add} aria-label="Add a remote" className="mt-1 flex max-w-[820px] flex-wrap items-end gap-3">
          <Field label="Name" className="w-40">
            <Input value={name} onChange={(event) => setName(event.target.value)} placeholder={suggestedName} spellCheck={false} />
          </Field>
          <Field label="Address" className="min-w-60 flex-1">
            <Input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://github.com/owner/repository.git" spellCheck={false} />
          </Field>
          <Button type="submit" disabled={url.trim() === "" || operation.isPending} className="h-8">
            Add remote
          </Button>
        </form>
      </Section>

      {editing === null && removing === null && operation.error !== null && <ErrorNotice title="Git did not change the remotes" error={operation.error} />}

      <p className="max-w-[72ch] text-sm text-fg-muted">
        Git signs in with its own credential helper. When that has no password, RustGit asks for it and hands it to Git, without keeping it.
      </p>

      {removing !== null && (
        <ConfirmDialog
          title={`Remove the remote ${removing}?`}
          confirmLabel="Remove remote"
          destructive
          busy={operation.isPending}
          onCancel={() => {
            operation.reset();
            setRemoving(null);
          }}
          onConfirm={() => run({ kind: "remove", name: removing }, `Removed remote ${removing}.`, () => setRemoving(null))}
        >
          <p>
            {repository?.name ?? "This repository"} forgets {removing} and the branches it showed from there. Nothing is deleted on the remote itself. Local branches stay, but no longer
            follow {removing}.
          </p>
          {operation.error !== null && <ErrorNotice title="Could not remove the remote" error={operation.error} />}
        </ConfirmDialog>
      )}
    </>
  );
}
