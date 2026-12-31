import { useId, useRef, type ReactNode, type RefObject } from "react";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { ErrorNotice } from "../../components/ErrorNotice";
import { Input } from "../../components/Input";
import { Field } from "../../components/Page";
import type { IpcError } from "../../services/ipc";
import type { BranchStatus, RefEntry, Remote } from "../../services/types";
import type { GitAction } from "../../stores/gitAction";
import { branchNameFrom } from "./names";

export type Of<K extends GitAction["kind"]> = Extract<GitAction, { kind: K }>;

/** What every action dialog needs to know about the repository. */
export interface ActionContext {
  repositoryId: number;
  repositoryName: string;
  branch: BranchStatus;
  /** Files with uncommitted changes. */
  changed: number;
  refs: readonly RefEntry[];
  /** True once `useRefs` has settled so branch existence checks are reliable. */
  refsReady: boolean;
  remotes: readonly Remote[];
  /** True once `useRemotes` has settled so auto-publish checks are reliable. */
  remotesReady: boolean;
  finish: () => void;
}

/** Choices with an explanation each, for a question with more than one good answer. */
export function Choices<T extends string>({
  label,
  value,
  onChange,
  choices,
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  choices: ReadonlyArray<{ value: T; title: string; text: ReactNode; disabled?: boolean }>;
}) {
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
export function Failure({ title, error, onClose }: { title: string; error: IpcError; onClose: () => void }) {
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

/** What went wrong, inside the dialog that caused it. */
export function Problem({ error }: { error: IpcError }) {
  return (
    <div className="mt-4">
      <ErrorNotice title="Git did not do it" error={error} />
    </div>
  );
}

/** Name of a branch, and what it becomes when Git would not take it as typed. */
export function BranchNameField({
  input,
  value,
  onChange,
  taken,
  label = "Name",
  placeholder,
  className = "",
}: {
  input: RefObject<HTMLInputElement | null>;
  value: string;
  onChange: (value: string) => void;
  taken: boolean;
  label?: string;
  placeholder?: string;
  className?: string;
}) {
  const name: string = branchNameFrom(value);
  return (
    <Field label={label} hint={name !== "" && name !== value ? `It will be called ${name}.` : ""} problem={taken ? `There is already a branch named ${name}.` : null} className={className}>
      <Input
        ref={input}
        value={value}
        {...(placeholder === undefined ? {} : { placeholder })}
        onChange={(event) => onChange(event.target.value)}
        spellCheck={false}
        autoComplete="off"
      />
    </Field>
  );
}

/** Lists uncommitted files that block an operation before anything changes. */
export function OverwriteWarning({ title, paths, hint }: { title: ReactNode; paths: readonly string[]; hint?: ReactNode }) {
  return (
    <div role="alert" className="mt-3 rounded-xl bg-del px-4 py-3 text-fg">
      <p className="font-semibold text-del-ink">{title}</p>
      {paths.length > 0 && <p data-selectable className="rg-code mt-1 max-h-32 overflow-y-auto break-words whitespace-pre-wrap text-fg-secondary">{paths.join("\n")}</p>}
      {hint !== undefined && <p className="mt-1">{hint}</p>}
    </div>
  );
}
