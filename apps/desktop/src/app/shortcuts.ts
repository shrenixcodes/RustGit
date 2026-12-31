import { useEffect, useRef } from "react";

/**
 * Shortcut strings use "+"-separated parts: modifiers ("Mod", "Shift", "Alt")
 * followed by one key name as in `KeyboardEvent.key` ("k", "Enter", "F5",
 * "ArrowUp"). "Mod" is Ctrl on Windows/Linux and Cmd on macOS; "Mod++" is Mod
 * with the plus key.
 */

export function isMac(platform: string = typeof navigator === "undefined" ? "" : navigator.userAgent): boolean {
  return /Mac|iPhone|iPad/i.test(platform);
}

function partsOf(shortcut: string): string[] {
  return shortcut.endsWith("++") ? [...shortcut.slice(0, -2).split("+"), "+"] : shortcut.split("+");
}

export function formatShortcut(shortcut: string, mac: boolean = isMac()): string {
  return partsOf(shortcut)
    .map((part: string) => {
      switch (part) {
        case "Mod":
          return mac ? "⌘" : "Ctrl";
        case "Alt":
          return mac ? "⌥" : "Alt";
        case "Shift":
          return mac ? "⇧" : "Shift";
        case "ArrowUp":
          return "↑";
        case "ArrowDown":
          return "↓";
        case "ArrowLeft":
          return "←";
        case "ArrowRight":
          return "→";
        case "Escape":
          return "Esc";
        case "-":
          return "−";
        default:
          return part.length === 1 ? part.toUpperCase() : part;
      }
    })
    .join(mac ? "" : "+");
}

export function matchesShortcut(event: KeyboardEvent, shortcut: string, mac: boolean = isMac()): boolean {
  const parts: string[] = partsOf(shortcut);
  const key: string = parts[parts.length - 1] ?? "";
  const wantMod: boolean = parts.includes("Mod");
  const wantShift: boolean = parts.includes("Shift");
  const wantAlt: boolean = parts.includes("Alt");
  const modPressed: boolean = mac ? event.metaKey : event.ctrlKey;
  const otherPressed: boolean = mac ? event.ctrlKey : event.metaKey;
  if (modPressed !== wantMod || otherPressed || event.altKey !== wantAlt) return false;
  // Some layouts need Shift to write a symbol ("?", "/"), so there it says nothing.
  const symbol: boolean = key.length === 1 && !/[a-z0-9]/i.test(key);
  if (!symbol && event.shiftKey !== wantShift) return false;
  return isKey(event, key);
}

/** By what the key writes or, where a layout writes something else there (Cyrillic, French digits), by its place. */
function isKey(event: KeyboardEvent, key: string): boolean {
  if (event.key.toLowerCase() === key.toLowerCase()) return true;
  // Plus without Shift, as in every browser.
  if (key === "+") return event.key === "=" && event.code === "Equal";
  if (/^[a-z]$/i.test(key)) return !/^[a-z]$/i.test(event.key) && event.code === `Key${key.toUpperCase()}`;
  return /^[0-9]$/.test(key) && event.code === `Digit${key}`;
}

/** True when the event target accepts text, so plain-key shortcuts must not fire. */
export function isTextInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  if (target.isContentEditable) {
    return true;
  }
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
    return true;
  }
  if (target instanceof HTMLInputElement) {
    return !["button", "checkbox", "radio", "range", "submit", "reset"].includes(target.type);
  }
  return false;
}

export interface ShortcutBinding {
  shortcut: string;
  run: () => void;
  /** Fire even while a text field has focus (only for modifier shortcuts). */
  allowInInput?: boolean;
  /** Fire while a page is open over the history. Nothing ever fires over a question. */
  allowOverPage?: boolean;
  enabled?: boolean;
}

/** Marks a modal dialog that is a page of the app and not a question. */
export const PAGE_DIALOG = { "data-page": "" } as const;

/** Registers window-level shortcuts. Bindings may change every render without re-subscribing. */
export function useShortcuts(bindings: readonly ShortcutBinding[]): void {
  const latest = useRef<readonly ShortcutBinding[]>(bindings);
  latest.current = bindings;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing) {
        return;
      }
      const binding: ShortcutBinding | undefined = latest.current.find((candidate) => candidate.enabled !== false && matchesShortcut(event, candidate.shortcut));
      if (binding === undefined || (isTextInput(event.target) && binding.allowInInput !== true)) return;
      // Do not trigger global shortcuts while a menu is open.
      if (document.querySelector('[role="menu"]') !== null) return;
      // Whatever a shortcut opens or runs would happen behind the modal.
      const open: HTMLElement[] = [...document.querySelectorAll<HTMLElement>("dialog[open]")];
      if (open.some((dialog) => dialog.dataset.page === undefined || binding.allowOverPage !== true)) return;
      event.preventDefault();
      // A key that is held down asks once.
      if (!event.repeat) binding.run();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

/** What the system's web view would do by itself: reload, print, find, zoom, go back, view source. */
const BROWSER_KEYS: readonly string[] = [
  "F3", "F5", "F7", "Mod+F5", "Shift+F5",
  "Mod+D", "Mod+E", "Mod+F", "Mod+G", "Mod+Shift+G", "Mod+H", "Mod+J", "Mod+L", "Mod+N", "Mod+O", "Mod+P", "Mod+R", "Mod+Shift+R", "Mod+S", "Mod+Shift+S", "Mod+T", "Mod+U",
  "Mod+0", "Mod++", "Mod+-", "Alt+ArrowLeft", "Alt+ArrowRight",
];

/** RustGit is not a page in a browser: its keys and its right click do nothing of their own. */
export function useNoBrowserHabits(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (BROWSER_KEYS.some((shortcut) => matchesShortcut(event, shortcut))) event.preventDefault();
    };
    // Where text is written or selected, the menu with Copy and Paste stays.
    const onContextMenu = (event: MouseEvent): void => {
      if (!isTextInput(event.target) && (window.getSelection()?.isCollapsed ?? true)) event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("contextmenu", onContextMenu);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("contextmenu", onContextMenu);
    };
  }, []);
}
