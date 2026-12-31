import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "../../components/Button";
import { Checkbox } from "../../components/Checkbox";
import { ErrorNotice } from "../../components/ErrorNotice";
import { Input } from "../../components/Input";
import { Field, Section } from "../../components/Page";
import { ignoreRejection } from "../../services/events";
import { ipc, toIpcError, type IpcError } from "../../services/ipc";
import { useGithubStatus } from "../../services/github";
import { startOperation, whenFinished } from "../../services/network";
import { useRepositoryStatus } from "../../services/queries";
import { useRemoteOperation, useRemotes } from "../../services/repositoryQueries";
import type { GithubRepository, OperationFinishedEvent } from "../../services/types";
import { notify } from "../../stores/notices";
import { GithubAccount } from "../settings/GithubAccount";

/** A GitHub repository name: letters, digits, dot, dash and underscore only. */
export function githubNameProblem(name: string): string | null {
  const trimmed: string = name.trim();
  if (trimmed === "") return null;
  if (!/^[A-Za-z0-9._-]+$/.test(trimmed)) return "Use letters, digits, dots, dashes and underscores only.";
  if (trimmed === "." || trimmed === "..") return "Use a real repository name.";
  return null;
}

type OnGithub = Pick<GithubRepository, "fullName" | "cloneUrl">;

/**
 * Creates a repository on GitHub, adds it as a remote and pushes the current
 * branch. Offered while there is no remote; it stays until the push is over,
 * although the remote exists by then. What was done is not done twice when
 * a later step fails.
 */
export function PublishToGithub({ repositoryId, defaultName }: { repositoryId: number; defaultName: string }) {
  const github = useGithubStatus();
  const status = useRepositoryStatus(repositoryId);
  const remotes = useRemotes(repositoryId);
  const addRemote = useRemoteOperation(repositoryId);
  const [name, setName] = useState<string>(defaultName.replace(/[^A-Za-z0-9._-]+/g, "-"));
  const [description, setDescription] = useState<string>("");
  const [isPrivate, setIsPrivate] = useState<boolean>(true);
  const [step, setStep] = useState<"form" | "working" | "done">("form");
  const [error, setError] = useState<IpcError | null>(null);
  /** The repository on GitHub, once it exists. */
  const [created, setCreated] = useState<OnGithub | null>(null);
  const here = useRef<boolean>(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  if (remotes.data === undefined || (remotes.data.length > 0 && step === "form" && created === null)) return null;
  const login: string | undefined = github.data?.account?.login;
  if (login === undefined && step === "form") {
    return (
      <Section title="Publish to GitHub" note="RustGit can create the repository on GitHub and put your commits there. Connect your account first.">
        <GithubAccount />
      </Section>
    );
  }

  const branch: string | null = status.data?.branch.head ?? null;
  /** Creating a repository that then stays empty helps nobody. */
  const missing: string | null =
    status.data === undefined
      ? null
      : status.data.branch.oid === null
        ? "There is nothing to publish yet. Make your first commit, then come back."
        : branch === null
          ? "No branch is checked out. Switch to one first, then publish it."
          : null;
  const problem: string | null = githubNameProblem(name);
  const ready: boolean = name.trim() !== "" && problem === null && branch !== null && missing === null && step === "form";

  const publish = async (existing: OnGithub | null): Promise<void> => {
    if (!ready || branch === null) return;
    setStep("working");
    setError(null);
    try {
      const target: OnGithub = existing ?? (await ipc.githubCreateRepository(name.trim(), isPrivate, description.trim() || undefined));
      setCreated(target);
      const byUrl = remotes.data?.find((remote) => remote.fetchUrl === target.cloneUrl);
      const byOrigin = remotes.data?.find((remote) => remote.name === "origin");
      let targetRemote: string = byUrl?.name ?? "origin";
      if (byUrl === undefined) {
        if (byOrigin !== undefined) {
          await addRemote.mutateAsync({ kind: "set_url", name: "origin", url: target.cloneUrl, push: false });
          if (byOrigin.pushUrl !== null && byOrigin.pushUrl !== byOrigin.fetchUrl) {
            await addRemote.mutateAsync({ kind: "set_url", name: "origin", url: target.cloneUrl, push: true });
          }
        } else {
          await addRemote.mutateAsync({ kind: "add", name: "origin", url: target.cloneUrl });
        }
      }
      const operation: string = await startOperation({
        kind: "push",
        label: `Publish ${branch} to GitHub`,
        repositoryId,
        start: () => ipc.startPush({ id: repositoryId, remote: targetRemote, branch, setUpstream: true, forceWithLease: false }),
      });
      const finished: OperationFinishedEvent = await whenFinished(operation);
      if (finished.outcome !== "succeeded") throw finished.error ?? { kind: "operation_cancelled", message: "The push was cancelled." };
      setStep("done");
      if (!here.current) notify(`${branch} is on GitHub as ${target.fullName}.`);
    } catch (cause: unknown) {
      const failure: IpcError = toIpcError(cause);
      setError(failure);
      setStep("form");
      if (!here.current) notify(`Publishing to GitHub did not finish: ${failure.message}`, { tone: "attention" });
    }
  };
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    void publish(created);
  };

  if (step === "done" && created !== null) {
    return (
      <Section title="Publish to GitHub">
        <p role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>
            <strong className="font-bold">{created.fullName}</strong> is on GitHub, with everything on {branch}.
          </span>
          <Button variant="text" onClick={() => void ipc.openGithubPage(`https://github.com/${created.fullName}`).catch(ignoreRejection)}>
            Open on GitHub
          </Button>
        </p>
      </Section>
    );
  }

  const working: boolean = step === "working";
  /** A repository of that name exists, but it was not made here. */
  const taken: boolean = created === null && error?.kind === "already_exists";
  return (
    <Section title="Publish to GitHub" note="Creates the repository on GitHub, adds it here as origin and pushes this branch.">
      <form onSubmit={submit} aria-label="Publish to GitHub">
        <div className="flex max-w-[820px] flex-wrap gap-3">
          <Field label="Name" className="w-72" hint={`github.com/${login ?? "…"}/${name.trim() || "…"}`} problem={problem}>
            <Input value={name} disabled={working || created !== null} spellCheck={false} onChange={(event) => setName(event.target.value)} />
          </Field>
          <Field label="Description (optional)" className="min-w-60 flex-1">
            <Input value={description} disabled={working || created !== null} onChange={(event) => setDescription(event.target.value)} />
          </Field>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
          <Button type="submit" variant="primary" disabled={!ready} className="h-8">
            {working ? "Publishing…" : created !== null ? "Try again" : "Publish to GitHub"}
          </Button>
          {created === null ? (
            <Checkbox checked={isPrivate} disabled={working} onChange={setIsPrivate} className="text-fg-secondary">
              Private: only you and people you invite can see it
            </Checkbox>
          ) : (
            <span className="text-fg-muted">{created.fullName} exists on GitHub. The commits are not there yet.</span>
          )}
        </div>
        {missing !== null && <p className="mt-2 text-warning">{missing}</p>}
      </form>
      {error !== null && (
        <div className="mt-4">
          <ErrorNotice
            title={taken ? "The name is taken" : "Could not publish to GitHub"}
            error={error}
            hint={taken ? "Choose another name, or use the repository that is there. That works when it is still empty." : null}
            actions={
              taken && login !== undefined ? (
                <Button onClick={() => void publish({ fullName: `${login}/${name.trim()}`, cloneUrl: `https://github.com/${login}/${name.trim()}.git` })}>Use the existing one</Button>
              ) : undefined
            }
          />
        </div>
      )}
    </Section>
  );
}
