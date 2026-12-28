import { useEffect, useId, useRef, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { Button, IconButton } from "../components/Button";
import { Dialog, DialogForm } from "../components/Dialog";
import { Input } from "../components/Input";
import { ipc } from "../services/ipc";
import type { CredentialExpired, CredentialRequest } from "../services/types";

/** The words of a prompt without the ": " behind them. */
export function promptLabel(prompt: string): string {
  return prompt.replace(/[:\s]+$/, "");
}

export type Question =
  /** ssh sees a server for the first time. `facts` is what it says about it. */
  | { about: "server"; server: string; facts: string }
  | { about: "key" }
  | { about: "sign-in"; server: string }
  | { about: "other" };

/** What Git or ssh wants to know. They ask in one text, in English, so its words are all there is to go by. */
export function understandPrompt(prompt: string): Question {
  const text: string = prompt.trim();
  const asked: number = text.search(/are you sure you want to continue connecting/i);
  if (asked >= 0) return { about: "server", server: /host '([^']+)'/i.exec(text)?.[1] ?? "this server", facts: text.slice(0, asked).trim() };
  if (/^enter passphrase for/i.test(text)) return { about: "key" };
  const address: string | undefined = /'https?:\/\/(?:[^'/]*@)?([^'/]+)/i.exec(text)?.[1];
  const login: string | undefined = /^\(?[^\s@()]+@([^\s)]+?)(?:\)|'s password)/i.exec(text)?.[1];
  const server: string | undefined = address ?? login;
  return server === undefined ? { about: "other" } : { about: "sign-in", server };
}

/**
 * Answers what Git and ssh ask while they work: names, passwords, passphrases
 * and whether a server is the right one. The answer goes straight back to the
 * waiting process. Questions queue; closing the dialog declines, and Git then
 * fails with a message about the sign-in.
 */
export function CredentialPrompt() {
  const [queue, setQueue] = useState<CredentialRequest[]>([]);

  useEffect(() => {
    let disposed = false;
    const stops: UnlistenFn[] = [];
    const follow = (listening: Promise<UnlistenFn>): void =>
      void listening
        .then((stop) => {
          if (disposed) stop();
          else stops.push(stop);
        })
        .catch(() => {});
    follow(listen<CredentialRequest>("credential-requested", (event) => setQueue((current) => [...current, event.payload])));
    follow(listen<CredentialExpired>("credential-expired", (event) => setQueue((current) => current.filter((item) => item.requestId !== event.payload.requestId))));
    return () => {
      disposed = true;
      for (const stop of stops) stop();
    };
  }, []);

  const current: CredentialRequest | undefined = queue[0];
  if (current === undefined) return null;
  const answer = (value: string | null): void => {
    void ipc.respondCredential(current.requestId, value).catch(() => {});
    setQueue((rest) => rest.slice(1));
  };
  const question: Question = understandPrompt(current.prompt);
  return question.about === "server" ? (
    <ServerQuestion key={current.requestId} question={question} onAnswer={answer} />
  ) : (
    <SecretQuestion key={current.requestId} request={current} question={question} onAnswer={answer} />
  );
}

function ServerQuestion({ question, onAnswer }: { question: Extract<Question, { about: "server" }>; onAnswer: (value: string | null) => void }) {
  const refuse = useRef<HTMLButtonElement>(null);
  return (
    <Dialog title={`Is this really ${question.server}?`} wide initialFocus={refuse} busy={false} onCancel={() => onAnswer("no")}>
      <p className="mt-2 text-fg-secondary">
        This computer has not connected to this server before. Compare the key below with the one that its owner publishes. If they differ, somebody may stand between you and
        the server.
      </p>
      <p data-selectable className="rg-code mt-3 rounded-md bg-canvas px-3 py-2 break-words whitespace-pre-wrap">
        {question.facts}
      </p>
      <p className="mt-3 text-fg-secondary">ssh remembers the key, so you are asked once for each server.</p>
      <div className="mt-6 flex justify-end gap-2">
        <Button ref={refuse} onClick={() => onAnswer("no")}>
          Do not connect
        </Button>
        <Button variant="primary" onClick={() => onAnswer("yes")}>
          Connect
        </Button>
      </div>
    </Dialog>
  );
}

interface SecretQuestionProps {
  request: CredentialRequest;
  question: Question;
  onAnswer: (value: string | null) => void;
}

function SecretQuestion({ request, question, onAnswer }: SecretQuestionProps) {
  const input = useRef<HTMLInputElement>(null);
  const id: string = useId();
  const [value, setValue] = useState<string>("");
  const [reveal, setReveal] = useState<boolean>(false);
  const { prompt, secret } = request;
  const title: string = question.about === "sign-in" ? `Sign in to ${question.server}` : question.about === "key" ? "Unlock your SSH key" : "Git needs an answer";
  const github: boolean = question.about === "sign-in" && question.server === "github.com" && secret;
  return (
    <Dialog title={title} initialFocus={input} busy={false} onCancel={() => onAnswer(null)}>
      <DialogForm submitLabel="Continue" ready onSubmit={() => onAnswer(value)} onCancel={() => onAnswer(null)}>
        <div className="space-y-1.5">
          <label htmlFor={id} data-selectable className="block break-words whitespace-pre-line text-fg-secondary">
            {promptLabel(prompt)}
          </label>
          <Input
            id={id}
            ref={input}
            type={secret && !reveal ? "password" : "text"}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            action={
              secret && (
                <IconButton label={reveal ? "Hide secret" : "Show secret"} onClick={() => setReveal(!reveal)} className="-mr-1.5">
                  {reveal ? <EyeOff aria-hidden className="size-4" /> : <Eye aria-hidden className="size-4" />}
                </IconButton>
              )
            }
          />
        </div>
        {github && <p className="text-fg-secondary">GitHub wants a personal access token here, not the password of your account. Once you connect GitHub in the settings, RustGit answers this for you.</p>}
        {secret && (
          <p className="text-fg-secondary">
            RustGit does not save or log this.{question.about !== "key" && " Git's credential helper, if you use one, may remember it."}
          </p>
        )}
      </DialogForm>
    </Dialog>
  );
}
