import { invoke } from "@tauri-apps/api/core";
import { listenTauriEvent } from "./events";
import { toIpcError } from "./ipc";
import type { ThemePreference } from "./types";

// Called by name: the window and webview classes of the Tauri API would add 30 kB for these few.

const LABEL = "main";
/** Outside the app (tests, a browser) there is no window to change; then nothing happens. */
const inApp = (): boolean => "__TAURI_INTERNALS__" in window;

function ask(command: string, value?: unknown): void {
  if (inApp()) void invoke(command, { label: LABEL, value }).catch(() => {});
}

/** The title bar belongs to the system, which has to be told when the app wears another theme than it does. */
export function themeTitleBar(theme: ThemePreference): void {
  ask("plugin:window|set_theme", theme === "system" ? null : theme);
}

/** Makes everything larger or smaller, as the zoom of a browser does: the layout sees a smaller or a larger window. */
export function scaleWindow(factor: number): void {
  ask("plugin:webview|set_webview_zoom", factor);
}

/**
 * From now on the window does not close by itself when somebody closes it:
 * `answer` is called instead. Returns how to end that. Only for as long as
 * there is a reason, so that a window that hangs can always be closed.
 */
export function onCloseRequest(answer: () => void): () => void {
  if (!inApp()) return () => {};
  return listenTauriEvent("tauri://close-requested", answer, { target: { kind: "Window", label: LABEL } });
}

/** Closes the window without asking anybody. */
export function closeWindow(): void {
  ask("plugin:window|destroy");
}

/** The version of the running app. */
export async function appVersion(): Promise<string> {
  if (!inApp()) {
    throw toIpcError({ kind: "internal", message: "App version is unavailable outside the desktop app." });
  }
  try {
    return await invoke<string>("plugin:app|version");
  } catch (error: unknown) {
    throw toIpcError(error);
  }
}
