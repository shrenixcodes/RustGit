import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const listeners = new Map<string, (event: { payload: unknown }) => void>();
const invokeMock = vi.fn(async () => null);

vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...(args as [])) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string, listener: (event: { payload: unknown }) => void) => {
    listeners.set(event, listener);
    return () => listeners.delete(event);
  }),
}));

const { CredentialPrompt, understandPrompt } = await import("./CredentialPrompt");

afterEach(() => {
  cleanup();
  listeners.clear();
  invokeMock.mockClear();
});

const HOST_KEY = `The authenticity of host 'git.example.com (203.0.113.7)' can't be established.
ED25519 key fingerprint is SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU.
This key is not known by any other names.
Are you sure you want to continue connecting (yes/no/[fingerprint])? `;

async function show(): Promise<void> {
  render(<CredentialPrompt />);
  await waitFor(() => expect(listeners.size).toBe(2));
}
const ask = (requestId: string, prompt: string, secret: boolean): void => act(() => listeners.get("credential-requested")?.({ payload: { requestId, prompt, secret } }));
const expire = (requestId: string): void => act(() => listeners.get("credential-expired")?.({ payload: { requestId } }));

describe("CredentialPrompt", () => {
  it("hides a secret until asked to show it, and passes it on", async () => {
    await show();
    ask("req-1", "Password for 'https://git.example.com': ", true);
    expect(screen.getByRole("dialog", { name: "Sign in to git.example.com" }).textContent).toContain("does not save or log");
    const input = screen.getByLabelText<HTMLInputElement>(/Password for 'https:\/\/git\.example\.com'/);
    expect(input.type).toBe("password");
    expect(document.activeElement).toBe(input);

    await userEvent.click(screen.getByRole("button", { name: "Show secret" }));
    expect(input.type).toBe("text");
    await userEvent.click(screen.getByRole("button", { name: "Hide secret" }));
    expect(input.type).toBe("password");

    await userEvent.type(input, "topsecret{Enter}");
    expect(invokeMock).toHaveBeenCalledWith("respond_credential", { requestId: "req-1", answer: "topsecret" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("declines when it is cancelled", async () => {
    await show();
    ask("req-1", "Username for 'https://git.example.com': ", false);
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(invokeMock).toHaveBeenCalledWith("respond_credential", { requestId: "req-1", answer: null });
  });

  it("asks about an unknown server with yes and no, and begins on no", async () => {
    await show();
    ask("req-1", HOST_KEY, false);
    const dialog = screen.getByRole("dialog", { name: "Is this really git.example.com (203.0.113.7)?" });
    // What ssh said, line by line, without the question that the buttons answer.
    expect(dialog.textContent).toContain("ED25519 key fingerprint is SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU.\nThis key");
    expect(dialog.textContent).not.toContain("yes/no");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(document.activeElement?.textContent).toBe("Do not connect");

    await userEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(invokeMock).toHaveBeenCalledWith("respond_credential", { requestId: "req-1", answer: "yes" });

    ask("req-2", HOST_KEY, false);
    await userEvent.keyboard("{Enter}");
    expect(invokeMock).toHaveBeenLastCalledWith("respond_credential", { requestId: "req-2", answer: "no" });
  });

  it("closes an expired prompt without touching the others in the queue", async () => {
    await show();
    ask("req-1", "Username for 'https://example.com': ", false);
    ask("req-2", "Password for 'https://example.com': ", true);
    screen.getByLabelText(/Username for/);

    expire("req-1");
    expect(screen.queryByLabelText(/Username for/)).toBeNull();
    screen.getByLabelText(/Password for/);

    expire("req-2");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();
  });
});

describe("understandPrompt", () => {
  it.each([
    ["Password for 'https://github.com': ", { about: "sign-in", server: "github.com" }],
    ["Password for 'https://***@git.example.com:8443/x': ", { about: "sign-in", server: "git.example.com:8443" }],
    ["git@git.example.com's password: ", { about: "sign-in", server: "git.example.com" }],
    ["(git@git.example.com) Password: ", { about: "sign-in", server: "git.example.com" }],
    ["Enter passphrase for key '/home/me/.ssh/id_ed25519': ", { about: "key" }],
    ["Enter PIN for authenticator: ", { about: "other" }],
  ])("%s", (prompt, expected) => {
    expect(understandPrompt(prompt)).toEqual(expected);
  });
});
