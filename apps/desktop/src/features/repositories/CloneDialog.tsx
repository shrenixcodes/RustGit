import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/Button";
import { Dialog, DialogForm } from "../../components/Dialog";
import { ErrorNotice } from "../../components/ErrorNotice";
import { Input } from "../../components/Input";
import { Field } from "../../components/Page";
import { PathText } from "../../components/PathText";
import { SegmentedControl, type SegmentOption } from "../../components/SegmentedControl";
import { ProgressSquares } from "../../app/ProgressSquares";
import { folderNameProblem, joinPath, likelyParentFolder } from "../../services/folders";
import { ipc, toIpcError, type IpcError } from "../../services/ipc";
import { cancelOperation, startOperation, whenFinished } from "../../services/network";
import { useRepositories } from "../../services/queries";
import type { GithubRepository, OperationFinishedEvent } from "../../services/types";
import { notify } from "../../stores/notices";
import { describeProgress, useOperations, type NetworkOperation } from "../../stores/operations";
import { usePreferences, type CloneSource } from "../../stores/preferences";
import { useUi } from "../../stores/ui";
import { FolderDestination } from "./FolderDestination";
import { GithubRepositoryPicker } from "./GithubRepositoryPicker";
import { useRepositoryActions } from "./useRepositoryActions";

const SOURCES: readonly SegmentOption<CloneSource>[] = [
  { value: "address", label: "From an address" },
  { value: "github", label: "From your GitHub account" },
];

/** What Git is given for what was typed: "owner/name" means GitHub, as it does there. */
export function addressFrom(text: string): string {
  const typed: string = text.trim();
  return /^[\w-]+\/[\w.-]+$/.test(typed) ? `https://github.com/${typed.replace(/\.git$/, "")}.git` : typed;
}

/** The folder name Git would choose for an address ("…/rustgit.git" → "rustgit"). */
export function directoryNameFor(address: string): string {
  const last: string = address.trim().replace(/[/\\]+$/, "").split(/[/\\:]/).pop() ?? "";
  return last.replace(/\.git$/i, "");
}

/**
 * Clones a repository and opens it. The clone goes on when the dialog is
 * closed: the top bar shows it then, and a message says when it is there.
 */
export function CloneDialog() {
  const repositories = useRepositories();
  const { open } = useRepositoryActions();
  const source: CloneSource = usePreferences((state) => state.cloneSource);
  const setSource = usePreferences((state) => state.setCloneSource);
  const [chosen, setChosen] = useState<GithubRepository | null>(null);
  const [typed, setTyped] = useState<string>("");
  const [parent, setParent] = useState<string>(() => likelyParentFolder(usePreferences.getState().parentFolder, repositories.data ?? []));
  const [name, setName] = useState<string>("");
  /** The folder that is being filled; null while the form is shown. */
  const [target, setTarget] = useState<string | null>(null);
  const [operationId, setOperationId] = useState<string | null>(null);
  const [result, setResult] = useState<IpcError | "cancelled" | null>(null);
  const first = useRef<HTMLElement | null>(null);
  const here = useRef<boolean>(true);

  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  // Back in the form after a clone that did not work out.
  useEffect(() => {
    if (result !== null) first.current?.focus();
  }, [result]);

  const close = (): void => useUi.getState().setForm(null);
  const address: string = source === "github" ? (chosen?.cloneUrl ?? "") : addressFrom(typed);
  const folder: string = name.trim() || directoryNameFor(address);
  const problem: string | null = folder !== "" ? folderNameProblem(folder) : null;

  const clone = async (): Promise<void> => {
    const into: string = parent.trim();
    setTarget(joinPath(into, folder));
    setOperationId(null);
    setResult(null);
    usePreferences.getState().setParentFolder(into);
    try {
      const id: string = await startOperation({ kind: "clone", label: `Clone ${folder}`, repositoryId: null, start: () => ipc.startClone(address, into, folder) });
      setOperationId(id);
      const finished: OperationFinishedEvent = await whenFinished(id);
      if (finished.outcome === "cancelled") {
        setTarget(null);
        setResult("cancelled");
        return;
      }
      const cloned: number | null = finished.repositoryId;
      if (finished.outcome === "failed" || cloned === null) throw finished.error;
      if (!here.current) return notify(`Cloned ${folder}.`, { action: { label: "Open", run: () => void open(cloned) } });
      close();
      await open(cloned);
    } catch (cause: unknown) {
      const error: IpcError = toIpcError(cause);
      setTarget(null);
      setResult(error);
      if (!here.current) notify(`${folder} was not cloned: ${error.message}`, { tone: "attention" });
    }
  };

  return (
    <Dialog title={target === null ? "Clone a repository" : `Cloning ${folder}`} initialFocus={first} busy={false} wide onCancel={close}>
      {target !== null ? (
        <Cloning operationId={operationId} target={target} onClose={close} />
      ) : (
        <DialogForm submitLabel="Clone" ready={address !== "" && parent.trim() !== "" && folder !== "" && problem === null} onSubmit={() => void clone()} onCancel={close}>
          <SegmentedControl label="Where to clone from" options={SOURCES} value={source} onChange={setSource} />
          {source === "github" ? (
            <GithubRepositoryPicker chosen={chosen} onChoose={setChosen} field={first} />
          ) : (
            <Field label="Address" hint={address === typed.trim() ? "What a website shows under “Clone” or “Code”. For GitHub, owner/name is enough." : address}>
              <Input
                ref={(node) => {
                  first.current = node;
                }}
                value={typed}
                spellCheck={false}
                autoComplete="off"
                placeholder="https://github.com/owner/name.git"
                onChange={(event) => setTyped(event.target.value)}
              />
            </Field>
          )}
          <FolderDestination
            parent={parent}
            onParentChange={setParent}
            name={name}
            onNameChange={setName}
            resolvedName={folder}
            nameLabel="Name of the new folder"
            namePlaceholder={directoryNameFor(address) || "the name of the repository"}
            problem={problem}
          />
          {result === "cancelled" && <p role="status">Cancelled. Nothing was left in the folder.</p>}
          {result !== null && result !== "cancelled" && <ErrorNotice title={`${folder || "The repository"} was not cloned`} error={result} />}
        </DialogForm>
      )}
    </Dialog>
  );
}

function Cloning({ operationId, target, onClose }: { operationId: string | null; target: string; onClose: () => void }) {
  const operation: NetworkOperation | undefined = useOperations((state) => (operationId === null ? undefined : state.operations[operationId]));
  const [cancelling, setCancelling] = useState<boolean>(false);
  const leave = useRef<HTMLButtonElement>(null);
  useEffect(() => leave.current?.focus(), []);

  const cancel = async (id: string): Promise<void> => {
    setCancelling(true);
    if (!(await cancelOperation(id).catch(() => false))) setCancelling(false);
  };
  return (
    <>
      <PathText path={target} className="mt-1 block text-fg-muted" />
      <ProgressSquares work={operation ?? { label: "Clone", phase: null, progress: null }} rows={2} className="mt-6" />
      <p className="rg-figures mt-2 text-fg-secondary">{operation === undefined ? "Starting…" : describeProgress(operation)}</p>
      <p className="mt-4 text-fg-muted">You need not wait here: closed, the clone goes on, and the display at the top shows how far it is.</p>
      <div className="mt-6 flex justify-end gap-2">
        <Button disabled={operationId === null || cancelling || operation?.cancellable !== true} onClick={() => operationId !== null && void cancel(operationId)}>
          {cancelling ? "Cancelling…" : "Cancel the clone"}
        </Button>
        <Button ref={leave} variant="primary" onClick={onClose}>
          Keep working
        </Button>
      </div>
    </>
  );
}
