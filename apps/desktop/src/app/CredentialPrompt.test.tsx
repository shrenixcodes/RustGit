import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const listeners = new Map<string, (event: { payload: unknown }) => void>();
const invokeMock = vi.fn(async () => null);

vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...(args as [])) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string, cb: (event: { payload: unknown }) => void) => {
    listeners.set(event, cb);
    return () => {
      listeners.delete(event);
    };
  }),
}));

const { CredentialPrompt } = await import("./CredentialPrompt");

afterEach(() => {
  cleanup();
  listeners.clear();
  invokeMock.mockClear();
});

describe("CredentialPrompt", () => {
  it("toggles secret visibility and submits or cancels cleanly", async () => {
    render(<CredentialPrompt />);
    await waitFor(() => expect(listeners.has("credential-requested")).toBe(true));
    act(() => {
      listeners.get("credential-requested")!({
        payload: { requestId: "req-1", prompt: "Password for 'https://github.com': ", secret: true },
      });
    });

    const input = await screen.findByLabelText(/Password for 'https:\/\/github\.com'/) as HTMLInputElement;
    expect(input.type).toBe("password");

    fireEvent.click(screen.getByRole("button", { name: "Show secret" }));
    expect(input.type).toBe("text");

    fireEvent.click(screen.getByRole("button", { name: "Hide secret" }));
    expect(input.type).toBe("password");

    fireEvent.change(input, { target: { value: "topsecret" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(invokeMock).toHaveBeenCalledWith("respond_credential", { requestId: "req-1", answer: "topsecret" });
  });

  it("closes an expired prompt without affecting other queued prompts", async () => {
    render(<CredentialPrompt />);
    await waitFor(() => {
      expect(listeners.has("credential-requested")).toBe(true);
      expect(listeners.has("credential-expired")).toBe(true);
    });

    act(() => {
      listeners.get("credential-requested")!({
        payload: { requestId: "req-1", prompt: "Username for 'https://example.com': ", secret: false },
      });
      listeners.get("credential-requested")!({
        payload: { requestId: "req-2", prompt: "Password for 'https://example.com': ", secret: true },
      });
    });

    await screen.findByLabelText(/Username for 'https:\/\/example\.com'/);

    act(() => {
      listeners.get("credential-expired")!({
        payload: { requestId: "req-1" },
      });
    });

    expect(screen.queryByLabelText(/Username for 'https:\/\/example\.com'/)).toBeNull();
    await screen.findByLabelText(/Password for 'https:\/\/example\.com'/);

    act(() => {
      listeners.get("credential-expired")!({
        payload: { requestId: "req-2" },
      });
    });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByLabelText(/Password for 'https:\/\/example\.com'/)).toBeNull();
  });
});
