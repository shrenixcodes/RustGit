import { useState, type ReactNode } from "react";
import type { IpcError } from "../services/ipc";
import type { ErrorKind } from "../services/types";
import { Button } from "./Button";

const HINTS: Partial<Record<ErrorKind, string>> = {
  git_not_found: "RustGit needs Git. Install it from git-scm.com, then start RustGit again.",
  not_a_repository: "This folder is not a Git repository. Choose another one, or create a repository in it.",
  invalid_path: "The folder is not there, or RustGit may not read it.",
  already_exists: "Nothing was created or changed. Choose another name, or open the folder that is there.",
  repository_not_found: "This repository is no longer in RustGit's list.",
  authentication_failed: "The remote did not accept your sign-in. Try again, and finish the sign-in window or the question that appears.",
  operation_in_progress: "Git is in the middle of a merge, rebase, cherry-pick or revert. Continue or abort it first; the uncommitted changes show how.",
};

/** Hooks and Git say last what matters most. */
const showEnd = (element: HTMLElement | null): void => {
  if (element !== null) element.scrollTop = element.scrollHeight;
};

interface ErrorNoticeProps {
  title: string;
  error: IpcError;
  /** What to do about it, when the usual advice for this kind of error does not fit; null for no advice. */
  hint?: ReactNode;
  actions?: ReactNode;
}

export function ErrorNotice({ title, error, hint = HINTS[error.kind] ?? null, actions }: ErrorNoticeProps) {
  const [copied, setCopied] = useState<boolean>(false);

  const copyError = () => {
    void navigator.clipboard?.writeText(error.message).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div role="alert" className="rg-notice-anim rounded-xl bg-del px-4 py-3.5">
      <p className="font-bold text-del-ink">{title}</p>
      {hint !== null && <p className="mt-1 max-w-[76ch] text-fg">{hint}</p>}
      <p ref={showEnd} key={error.message} data-selectable className="rg-code mt-2 max-h-48 overflow-y-auto break-words whitespace-pre-wrap text-fg-secondary">
        {error.message}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {actions}
        <Button variant="text" onClick={copyError} className={actions === undefined ? "-ml-2" : ""}>
          {copied ? "Copied" : "Copy message"}
        </Button>
      </div>
    </div>
  );
}
