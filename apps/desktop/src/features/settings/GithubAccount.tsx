import { useCallback, useState, type FormEvent } from "react";
import { Eye, EyeOff } from "lucide-react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Button, IconButton } from "../../components/Button";
import { CopyButton } from "../../components/CopyButton";
import { ErrorNotice } from "../../components/ErrorNotice";
import { Input } from "../../components/Input";
import { Field } from "../../components/Page";
import { ignoreRejection } from "../../services/events";
import { ipc, toIpcError, type IpcError } from "../../services/ipc";
import { githubStatusKey, useGithubSignInEvents, useGithubStatus } from "../../services/github";
import type { GithubDeviceCode, GithubSignInFinished } from "../../services/types";

/** GitHub's form for a new token, with what RustGit needs filled in. */
const NEW_TOKEN = "https://github.com/settings/tokens/new?scopes=repo&description=RustGit";

/**
 * GitHub sign-in with the device flow: RustGit shows a code, the person
 * enters it on github.com, and the token goes to the operating system's
 * credential store. RustGit never sees the GitHub password. A build without
 * a client id takes a token instead.
 */
export function GithubAccount() {
  const client: QueryClient = useQueryClient();
  const status = useGithubStatus();
  const [code, setCode] = useState<GithubDeviceCode | null>(null);
  const [failure, setFailure] = useState<{ title: string; error: IpcError } | null>(null);
  const [busy, setBusy] = useState<boolean>(false);
  const [token, setToken] = useState<string>("");
  const [visible, setVisible] = useState<boolean>(false);
  const [withToken, setWithToken] = useState<boolean>(false);

  const finished = useCallback((result: GithubSignInFinished): void => {
    setCode(null);
    setFailure(result.error === null ? null : { title: "The sign-in did not finish", error: toIpcError({ kind: "internal", message: result.error }) });
  }, []);
  useGithubSignInEvents(finished);

  /** Runs a step, and says which one it was when it fails. */
  const attempt = async (title: string, step: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setFailure(null);
    try {
      await step();
    } catch (cause: unknown) {
      setFailure({ title, error: toIpcError(cause) });
    } finally {
      setBusy(false);
    }
  };
  const start = (): Promise<void> =>
    attempt("Could not start the sign-in", async () => {
      const started: GithubDeviceCode = await ipc.githubStartSignIn();
      setCode(started);
      // Take the person straight to the page where the code is entered.
      void ipc.openGithubPage(started.verification_uri).catch(ignoreRejection);
    });
  const cancel = (): void => {
    setCode(null);
    void ipc.githubCancelSignIn().catch(ignoreRejection);
  };
  const signOut = (): Promise<void> =>
    attempt("Could not sign out", async () => {
      await ipc.githubSignOut();
      await client.invalidateQueries({ queryKey: githubStatusKey });
    });
  const saveToken = (event: FormEvent): void => {
    event.preventDefault();
    if (token.trim() === "" || busy) return;
    void attempt("The token was not saved", async () => {
      await ipc.githubSavePat(token.trim());
      setToken("");
      await client.invalidateQueries({ queryKey: githubStatusKey });
    });
  };

  if (status.isPending) return <p className="rg-late text-fg-muted">Asking GitHub…</p>;
  if (status.isError) {
    return <ErrorNotice title="Could not check the GitHub account" error={status.error} hint={null} actions={<Button onClick={() => void status.refetch()}>Try again</Button>} />;
  }

  const { account, configured } = status.data;
  return (
    <div className="space-y-4">
      {account !== null ? (
        <div className="flex min-h-9 flex-wrap items-center gap-x-4 gap-y-1">
          <p className="mr-auto">
            Signed in as <strong className="font-bold">{account.login}</strong>
            <span className="text-fg-muted">, with a token in the credential store of this computer</span>
          </p>
          <Button variant="text" disabled={busy} onClick={() => void signOut()}>
            Sign out
          </Button>
        </div>
      ) : code !== null ? (
        <div role="status" className="rg-notice-anim rounded-xl bg-fill px-5 py-4">
          <p>
            Enter this code on <span className="font-semibold">{code.verification_uri.replace("https://", "")}</span>, and allow RustGit there.
          </p>
          <p className="mt-2 flex items-center gap-2">
            <span data-selectable className="font-mono text-2xl font-semibold tracking-[0.08em]">
              {code.user_code}
            </span>
            <CopyButton value={code.user_code} label="Copy the code" />
          </p>
          <div className="mt-3 flex items-center gap-2">
            <Button onClick={() => void ipc.openGithubPage(code.verification_uri).catch(ignoreRejection)}>Open the page again</Button>
            <Button variant="text" onClick={cancel}>
              Cancel
            </Button>
            <span className="ml-2 text-fg-muted">Waiting for GitHub…</span>
          </div>
        </div>
      ) : (
        <>
          {configured && (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="primary" disabled={busy} onClick={() => void start()}>
                Sign in with the browser
              </Button>
              {!withToken && (
                <Button variant="text" onClick={() => setWithToken(true)}>
                  Use a token instead
                </Button>
              )}
            </div>
          )}
          {(withToken || !configured) && (
            <form onSubmit={saveToken} aria-label="Sign in with a token" className="rg-notice-anim">
              <div className="flex max-w-[720px] items-end gap-2">
                <Field label="GitHub token" className="min-w-0 flex-1">
                  <Input
                    type={visible ? "text" : "password"}
                    value={token}
                    disabled={busy}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="ghp_… or github_pat_…"
                    onChange={(event) => setToken(event.target.value)}
                    action={
                      <IconButton label={visible ? "Hide the token" : "Show the token"} onClick={() => setVisible(!visible)} className="-mr-1.5 size-6">
                        {visible ? <EyeOff aria-hidden className="size-4" /> : <Eye aria-hidden className="size-4" />}
                      </IconButton>
                    }
                  />
                </Field>
                <Button type="submit" variant={configured ? "secondary" : "primary"} disabled={busy || token.trim() === ""} className="h-8">
                  {busy ? "Checking…" : "Sign in"}
                </Button>
              </div>
              <p className="mt-2 text-fg-muted">
                A token is a password for apps.{" "}
                <Button variant="text" onClick={() => void ipc.openGithubPage(NEW_TOKEN).catch(ignoreRejection)} className="-mx-1 h-6">
                  Make one on GitHub
                </Button>{" "}
                It needs the permission “repo”, which is already ticked there.
              </p>
            </form>
          )}
        </>
      )}
      {failure !== null && <ErrorNotice title={failure.title} error={failure.error} hint={null} />}
    </div>
  );
}
