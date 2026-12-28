/**
 * Every keyboard shortcut RustGit handles, for the page that lists them ("?").
 * Kept beside the handlers' own lists (AppShell, ThreadView, ReviewList,
 * ConflictResolver); `shortcutReference.test.ts` checks the ones that work
 * anywhere against AppShell, so the page cannot drift from what works.
 */

export interface ShortcutEntry {
  /** Different ways to say the same. */
  keys: readonly string[];
  action: string;
}

export interface ShortcutGroup {
  title: string;
  /** Where the keys work. */
  scope?: string;
  entries: readonly ShortcutEntry[];
}

export const GLOBAL_SHORTCUTS: readonly ShortcutEntry[] = [
  { keys: ["Mod+K", "Mod+Shift+P"], action: "Commands" },
  { keys: ["Mod+F", "/"], action: "Search commits" },
  { keys: ["Mod+1"], action: "History" },
  { keys: ["Mod+2"], action: "Map" },
  { keys: ["Mod+B"], action: "Switch branch" },
  { keys: ["Mod+Shift+N"], action: "New branch" },
  { keys: ["Mod+Shift+F"], action: "Fetch" },
  { keys: ["Mod+Shift+L"], action: "Pull" },
  { keys: ["Mod+Shift+U"], action: "Push" },
  { keys: ["Mod+P"], action: "Switch repository" },
  { keys: ["Mod+O"], action: "Open a folder" },
  { keys: ["Mod+N"], action: "New repository" },
  { keys: ["Mod+Shift+O"], action: "All repositories" },
  { keys: ["Mod+J"], action: "Activity" },
  { keys: ["Mod+R", "F5"], action: "Read everything again" },
  { keys: ["Mod++", "Mod+-"], action: "Larger, smaller" },
  { keys: ["Mod+0"], action: "Normal size" },
  { keys: ["Mod+Shift+D"], action: "Quiet or deep workspace" },
  { keys: ["Mod+,"], action: "Settings" },
  { keys: ["?"], action: "This page" },
];

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  { title: "Anywhere", entries: GLOBAL_SHORTCUTS },
  {
    title: "In the history",
    entries: [
      { keys: ["ArrowUp", "ArrowDown"], action: "Previous, next commit" },
      { keys: ["PageUp", "PageDown"], action: "One screen up, down" },
      { keys: ["Home", "End"], action: "Newest, oldest that is loaded" },
      { keys: ["Enter", "ArrowRight"], action: "Open the commit" },
      { keys: ["Escape", "ArrowLeft"], action: "Close it" },
      { keys: ["c"], action: "Write the next commit" },
      { keys: ["Mod+Enter"], action: "Commit, while writing it" },
    ],
  },
  {
    title: "In the uncommitted changes",
    entries: [
      { keys: ["ArrowUp", "ArrowDown"], action: "Previous, next file, hunk or line" },
      { keys: ["ArrowRight", "ArrowLeft"], action: "Into the file and its hunks, and out again" },
      { keys: ["n", "p"], action: "Next, previous hunk" },
      { keys: ["Shift+ArrowUp", "Shift+ArrowDown"], action: "Choose several lines" },
      { keys: ["Space"], action: "Stage or unstage; choose a line" },
      { keys: ["s", "u"], action: "Stage, unstage" },
      { keys: ["d", "Delete"], action: "Discard (asks first)" },
      { keys: ["Enter"], action: "Open or close the diff, or resolve a conflict" },
      { keys: ["Escape"], action: "Drop the chosen lines, then close" },
    ],
  },
  {
    title: "While resolving a conflict",
    entries: [
      { keys: ["Mod+Enter"], action: "Mark resolved" },
      { keys: ["Escape"], action: "Back to the changes" },
    ],
  },
];
