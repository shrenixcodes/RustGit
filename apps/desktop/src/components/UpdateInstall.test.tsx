import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

const { UpdateBanner } = await import("./UpdateBanner");
const { SettingsView } = await import("../features/settings/SettingsView");
const { UpdateInstallProvider } = await import("../services/updateInstall");
const { renderWithClient } = await import("../test/renderWithClient");

const update = {
  hasUpdate: true, currentVersion: "1.0.0", latestVersion: "1.0.1", releaseNotes: null,
  publishedAt: null, assetName: "setup.exe", downloadUrl: "https://github.com/example/release/setup.exe",
  assetDigest: "sha256:2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
  releaseUrl: "https://github.com/shrenixcodes/RustGit/releases/tag/v1.0.1",
};

beforeEach(() => {
  invokeMock.mockImplementation(async (command: string) => {
    switch (command) {
      case "check_for_update": return update;
      case "get_settings": return { theme: "system" };
      case "git_info": return { version: "2.0", executable: "git" };
      case "github_status": return { configured: false, account: null };
      case "command_history": return [];
      default: throw { kind: "internal", message: command };
    }
  });
});

afterEach(() => { cleanup(); invokeMock.mockReset(); });

function renderUpdateSurfaces() {
  return renderWithClient(<UpdateInstallProvider><UpdateBanner /><SettingsView /></UpdateInstallProvider>);
}

describe("update installation", () => {
  it("locks both buttons for one install and shares the closing message", async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const fallback = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation((command: string, args?: unknown) => command === "install_update" ? pending : fallback(command, args));
    renderUpdateSurfaces();
    const buttons = await screen.findAllByRole("button", { name: "Install update" });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0]!);
    fireEvent.click(buttons[1]!);
    await waitFor(() => expect(invokeMock.mock.calls.filter(([command]) => command === "install_update")).toHaveLength(1));
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Preparing installer…" }).every((button) => (button as HTMLButtonElement).disabled)).toBe(true));
    await act(async () => { finish(); await pending; });
    expect(await screen.findAllByText("Installer is ready. RustGit will now close.")).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "Closing…" }).every((button) => (button as HTMLButtonElement).disabled)).toBe(true);
  });

  it("shares failures and allows a retry", async () => {
    const fallback = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation((command: string, args?: unknown) => command === "install_update"
      ? Promise.reject({ kind: "internal", message: "download failed" }) : fallback(command, args));
    renderUpdateSurfaces();
    fireEvent.click((await screen.findAllByRole("button", { name: "Install update" }))[0]!);
    await waitFor(() => expect(screen.getAllByText(/download failed/)).toHaveLength(2));
    expect(screen.getAllByRole("button", { name: "Install update" }).every((button) => !(button as HTMLButtonElement).disabled)).toBe(true);
    fireEvent.click(screen.getAllByRole("button", { name: "Install update" })[1]!);
    await waitFor(() => expect(invokeMock.mock.calls.filter(([command]) => command === "install_update")).toHaveLength(2));
  });

  it("shows installation progress even if the banner was dismissed", async () => {
    const pending = new Promise<void>(() => {});
    const fallback = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation((command: string, args?: unknown) => command === "install_update" ? pending : fallback(command, args));
    renderUpdateSurfaces();
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss update notification" }));
    fireEvent.click(await screen.findByRole("button", { name: "Install update" }));
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Preparing installer…" })).toHaveLength(2));
  });

  it("offers the release page when installation must be manual", async () => {
    const fallback = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation((command: string, args?: unknown) => command === "check_for_update"
      ? Promise.resolve({ ...update, downloadUrl: null, assetName: null })
      : command === "open_github_page" ? Promise.resolve() : fallback(command, args));
    renderUpdateSurfaces();
    fireEvent.click(await screen.findByRole("button", { name: "View release on GitHub" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("open_github_page", { url: update.releaseUrl }));
    expect(screen.queryByRole("button", { name: "Install update" })).toBeNull();
  });

  it("offers the release page when no checksum was published", async () => {
    const fallback = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation((command: string, args?: unknown) => command === "check_for_update"
      ? Promise.resolve({ ...update, assetDigest: null })
      : command === "open_github_page" ? Promise.resolve() : fallback(command, args));
    renderUpdateSurfaces();
    fireEvent.click(await screen.findByRole("button", { name: "View release on GitHub" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("open_github_page", { url: update.releaseUrl }));
    expect(screen.queryByRole("button", { name: "Install update" })).toBeNull();
  });

  it("reports errors opening the manual release page", async () => {
    const fallback = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation((command: string, args?: unknown) => command === "check_for_update"
      ? Promise.resolve({ ...update, downloadUrl: null, assetName: null })
      : command === "open_github_page" ? Promise.reject({ kind: "internal", message: "browser unavailable" }) : fallback(command, args));
    renderUpdateSurfaces();
    fireEvent.click(await screen.findByRole("button", { name: "View release on GitHub" }));
    expect((await screen.findByRole("alert")).textContent).toContain("browser unavailable");
  });
});
