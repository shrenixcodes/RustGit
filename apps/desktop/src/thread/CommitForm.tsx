import { useState, type FormEvent, type RefObject } from "react";
import { Button } from "../components/Button";
import { Checkbox } from "../components/Checkbox";
import { ErrorNotice } from "../components/ErrorNotice";
import { Input } from "../components/Input";
import { Field } from "../components/Page";
import { useSetCommitIdentity } from "../services/queries";
import type { CommitContext, SigningMode } from "../services/types";
import { countLines } from "./diffParts";
import { headlineLength } from "./message";
import { describeStaged, summaryHint } from "./NowRow";
import { SUMMARY_GUIDE, type CommitComposer } from "./useCommitComposer";

const SIGNED: Record<Exclude<SigningMode, "off">, string> = { gpg: "signed with GPG", ssh: "signed with SSH", x509: "signed with X.509" };

/** Where the next commit is written, for the keyboard. */
export interface MessageFields {
  summary: HTMLTextAreaElement | null;
  description: HTMLTextAreaElement | null;
}

interface CommitFormProps {
  repositoryId: number;
  composer: CommitComposer;
  /** Files with changes, staged or not. */
  changedFiles: number;
  fields: RefObject<MessageFields>;
  /** Escape in one of the fields: on to the files. */
  onLeave: () => void;
  onGoTo: (oid: string) => void;
}

/** The next commit, laid out like one that is made already: what it does as a headline, and why, how much and by whom beside it. */
export function CommitForm({ repositoryId, composer, changedFiles, fields, onLeave, onGoTo }: CommitFormProps) {
  const { draft, amending, amendable, merging, stagedFiles, identityMissing, mutation, refused, reason, done } = composer;
  const context: CommitContext | undefined = composer.context.data;
  const totals = composer.totals.data;
  const lines: string | null = stagedFiles > 0 && totals !== undefined ? countLines(totals.added, totals.deleted) : null;
  const length: number = draft.summary.trim().length;

  return (
    <header className="grid shrink-0 gap-x-10 gap-y-2 pt-4 pr-16 pb-3 pl-8 @min-[820px]/page:grid-cols-[minmax(0,1.32fr)_minmax(0,1fr)]">
      <div className="min-w-0">
        <textarea
          ref={(element) => {
            fields.current.summary = element;
          }}
          aria-label="Summary of the next commit"
          value={draft.summary}
          rows={1}
          data-length={headlineLength(draft.summary)}
          // A summary is one line for Git, however many it takes here.
          onChange={(event) => composer.update({ summary: event.target.value.replace(/\s*\n\s*/g, " ") })}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.ctrlKey && !event.metaKey) {
              event.preventDefault();
              if (!event.nativeEvent.isComposing) fields.current.description?.focus();
            } else if (event.key === "Escape") {
              event.preventDefault();
              onLeave();
            }
          }}
          placeholder={summaryHint(composer, changedFiles > 0)}
          className="rg-headline block field-sizing-content max-h-[calc(3lh+8px)] w-full resize-none overflow-y-auto bg-transparent pb-2 text-fg outline-none"
        />
        {(refused || length > SUMMARY_GUIDE || done !== null || mutation.isPending) && (
          <p className="flex min-h-7 flex-wrap items-center gap-x-4">
            {refused && (
              <span role="alert" className="text-danger">
                {reason}
              </span>
            )}
            {length > SUMMARY_GUIDE && (
              <span title={`Lists cut summaries off after about ${SUMMARY_GUIDE} characters`} className="rg-figures text-warning">
                {length} characters
              </span>
            )}
            {mutation.isPending && <span className="rg-late text-fg-muted">Committing…</span>}
            {done !== null && (
              <Button variant="text" title="Show this commit" onClick={() => onGoTo(done.oid)} className="rg-notice-anim -ml-2 text-success">
                committed {done.oid.slice(0, 7)}
              </Button>
            )}
          </p>
        )}
      </div>

      <div className="min-w-0 pt-1">
        <textarea
          ref={(element) => {
            fields.current.description = element;
          }}
          aria-label="Description"
          value={draft.description}
          rows={2}
          onChange={(event) => composer.update({ description: event.target.value })}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            onLeave();
          }}
          placeholder="Description (optional)"
          className="block field-sizing-content max-h-[8lh] min-h-[2lh] w-full resize-none overflow-y-auto bg-transparent text-lg text-fg outline-none"
        />
        <div className="mt-1 flex min-h-7 flex-wrap items-center gap-x-4 gap-y-1 text-fg-muted">
          {changedFiles > 0 && <span className="rg-figures font-semibold text-fg">{describeStaged(stagedFiles, changedFiles)}</span>}
          {lines !== null && (
            <span className="rg-figures" aria-label={`${totals?.added} ${totals?.added === 1 ? "line" : "lines"} added, ${totals?.deleted} removed in the staged changes`}>
              {lines}
            </span>
          )}
          {amendable && context?.head != null && (
            <Checkbox checked={amending} onChange={composer.toggleAmend} title={`Replaces “${context.head.summary}”`} className="text-fg-secondary">
              Amend last commit
            </Checkbox>
          )}
          {context !== undefined && !identityMissing && (
            <span data-selectable className="min-w-0 truncate" title="Author of the next commit">
              {context.authorName} &lt;{context.authorEmail}&gt;{context.signing !== "off" && `, ${SIGNED[context.signing]}`}
            </span>
          )}
        </div>
        {merging && <p className="mt-1 text-fg-secondary">This commit completes the merge.</p>}
        {amending && context?.head?.onUpstream === true && (
          <p className="mt-1 text-warning">The last commit has been pushed already. Amending replaces it, so the next push has to be a force push.</p>
        )}
      </div>

      {identityMissing && <IdentityForm repositoryId={repositoryId} name={context?.authorName ?? ""} email={context?.authorEmail ?? ""} />}
      {mutation.error !== null && (
        <div className="col-span-full">
          <ErrorNotice title={amending ? "Git did not amend the commit" : "Git did not create the commit"} error={mutation.error} />
        </div>
      )}
    </header>
  );
}

/** Git puts a name and an email into every commit; without them there is none. */
function IdentityForm({ repositoryId, name: knownName, email: knownEmail }: { repositoryId: number; name: string; email: string }) {
  const [name, setName] = useState<string>(knownName);
  const [email, setEmail] = useState<string>(knownEmail);
  const save = useSetCommitIdentity(repositoryId);
  const valid: boolean = name.trim() !== "" && email.trim() !== "" && !/[\x00-\x1f\x7f]/.test(name + email);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (valid && !save.isPending) save.mutate({ name, email });
  };
  return (
    <form onSubmit={submit} className="col-span-full rounded-xl bg-fill px-4 py-3.5">
      <p className="font-bold">Who is committing?</p>
      <p className="mt-0.5 text-fg-secondary">Git writes a name and an email into every commit. This sets them for this repository.</p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <Field label="Your name" className="w-60">
          <Input value={name} autoComplete="name" onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label="Email" className="w-72">
          <Input type="email" value={email} autoComplete="email" onChange={(event) => setEmail(event.target.value)} />
        </Field>
        <Button type="submit" variant="primary" disabled={!valid || save.isPending} className="h-8">
          {save.isPending ? "Saving…" : "Save identity"}
        </Button>
      </div>
      {save.error !== null && (
        <div className="mt-3">
          <ErrorNotice title="Could not save your name and email" error={save.error} />
        </div>
      )}
    </form>
  );
}
