import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, renderHook } from "@testing-library/react";
import { formatShortcut, isTextInput, matchesShortcut, useNoBrowserHabits, useShortcuts } from "./shortcuts";

function key(init: KeyboardEventInit): KeyboardEvent {
  return new KeyboardEvent("keydown", { cancelable: true, ...init });
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe("formatShortcut", () => {
  it("uses Ctrl on Windows and symbols on macOS", () => {
    expect(formatShortcut("Mod+K", false)).toBe("Ctrl+K");
    expect(formatShortcut("Mod+Shift+P", true)).toBe("⌘⇧P");
    expect(formatShortcut("Escape", false)).toBe("Esc");
  });

  it("does not lose the plus key", () => {
    expect(formatShortcut("Mod++", false)).toBe("Ctrl++");
    expect(formatShortcut("Mod++", true)).toBe("⌘+");
  });
});

describe("matchesShortcut", () => {
  it("matches Mod to Ctrl on Windows and Meta on macOS", () => {
    expect(matchesShortcut(key({ key: "k", ctrlKey: true }), "Mod+K", false)).toBe(true);
    expect(matchesShortcut(key({ key: "k", metaKey: true }), "Mod+K", false)).toBe(false);
    expect(matchesShortcut(key({ key: "k", metaKey: true }), "Mod+K", true)).toBe(true);
  });

  it("requires exact modifiers for letters and digits", () => {
    expect(matchesShortcut(key({ key: "K", ctrlKey: true, shiftKey: true }), "Mod+K", false)).toBe(false);
    expect(matchesShortcut(key({ key: "k" }), "Mod+K", false)).toBe(false);
    expect(matchesShortcut(key({ key: "F5" }), "F5", false)).toBe(true);
    expect(matchesShortcut(key({ key: "1", ctrlKey: true, shiftKey: true }), "Mod+1", false)).toBe(false);
  });

  it("ignores Shift for symbol keys", () => {
    expect(matchesShortcut(key({ key: "?", shiftKey: true }), "?", false)).toBe(true);
    expect(matchesShortcut(key({ key: "/", shiftKey: true }), "/", false)).toBe(true);
  });

  it("goes by the place of a key where the layout writes something else there", () => {
    // Russian and French.
    expect(matchesShortcut(key({ key: "л", code: "KeyK", ctrlKey: true }), "Mod+K", false)).toBe(true);
    expect(matchesShortcut(key({ key: "&", code: "Digit1", ctrlKey: true }), "Mod+1", false)).toBe(true);
    // Dvorak writes Latin letters elsewhere: there the letter counts.
    expect(matchesShortcut(key({ key: "t", code: "KeyK", ctrlKey: true }), "Mod+K", false)).toBe(false);
  });

  it("takes plus with and without Shift, and from the number pad", () => {
    expect(matchesShortcut(key({ key: "=", code: "Equal", ctrlKey: true }), "Mod++", false)).toBe(true);
    expect(matchesShortcut(key({ key: "+", code: "Equal", ctrlKey: true, shiftKey: true }), "Mod++", false)).toBe(true);
    expect(matchesShortcut(key({ key: "+", code: "NumpadAdd", ctrlKey: true }), "Mod++", false)).toBe(true);
    expect(matchesShortcut(key({ key: "=", code: "Digit0", ctrlKey: true, shiftKey: true }), "Mod++", false)).toBe(false);
  });
});

describe("isTextInput", () => {
  it("treats text fields as inputs and buttons as not", () => {
    const text: HTMLInputElement = document.createElement("input");
    const checkbox: HTMLInputElement = document.createElement("input");
    checkbox.type = "checkbox";
    expect(isTextInput(text)).toBe(true);
    expect(isTextInput(checkbox)).toBe(false);
    expect(isTextInput(document.createElement("textarea"))).toBe(true);
    expect(isTextInput(document.createElement("button"))).toBe(false);
  });
});

describe("useShortcuts", () => {
  const openDialog = (page: boolean): HTMLDialogElement => {
    const dialog: HTMLDialogElement = document.createElement("dialog");
    dialog.setAttribute("open", "");
    if (page) dialog.dataset.page = "";
    document.body.append(dialog);
    return dialog;
  };

  it("fires over a page only what may, and nothing over a question", () => {
    const push = vi.fn();
    const palette = vi.fn();
    renderHook(() =>
      useShortcuts([
        { shortcut: "F8", run: push },
        { shortcut: "F9", run: palette, allowOverPage: true },
      ]),
    );
    const page = openDialog(true);
    window.dispatchEvent(key({ key: "F8" }));
    window.dispatchEvent(key({ key: "F9" }));
    expect([push.mock.calls.length, palette.mock.calls.length]).toEqual([0, 1]);

    const question = openDialog(false);
    window.dispatchEvent(key({ key: "F9" }));
    expect(palette).toHaveBeenCalledTimes(1);

    question.remove();
    page.remove();
    window.dispatchEvent(key({ key: "F8" }));
    expect(push).toHaveBeenCalledTimes(1);
  });

  it("ignores global shortcuts while a menu is open", () => {
    const run = vi.fn();
    renderHook(() => useShortcuts([{ shortcut: "F8", run }]));
    const menu: HTMLUListElement = document.createElement("ul");
    menu.setAttribute("role", "menu");
    document.body.append(menu);
    window.dispatchEvent(key({ key: "F8" }));
    expect(run).not.toHaveBeenCalled();
    menu.remove();
    window.dispatchEvent(key({ key: "F8" }));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("runs once while a key is held down", () => {
    const run = vi.fn();
    renderHook(() => useShortcuts([{ shortcut: "Mod+Shift+U", run }]));
    window.dispatchEvent(key({ key: "U", ctrlKey: true, shiftKey: true }));
    const held = key({ key: "U", ctrlKey: true, shiftKey: true, repeat: true });
    window.dispatchEvent(held);
    expect(run).toHaveBeenCalledTimes(1);
    expect(held.defaultPrevented).toBe(true);
  });
});

describe("useNoBrowserHabits", () => {
  it("keeps the web view from reloading, printing and opening its own menu", () => {
    renderHook(() => useNoBrowserHabits());
    for (const init of [{ key: "F5" }, { key: "r", ctrlKey: true }, { key: "p", ctrlKey: true }]) {
      const event = key(init);
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    }
    const typing = key({ key: "v", ctrlKey: true });
    window.dispatchEvent(typing);
    expect(typing.defaultPrevented).toBe(false);

    const box = document.createElement("div");
    const field = document.createElement("textarea");
    document.body.append(box, field);
    // fireEvent returns false when the default was prevented.
    expect(fireEvent.contextMenu(box)).toBe(false);
    expect(fireEvent.contextMenu(field)).toBe(true);
  });
});
