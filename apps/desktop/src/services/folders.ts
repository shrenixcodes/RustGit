import { open } from "@tauri-apps/plugin-dialog";
import type { RepositoryEntry } from "./types";

/** Lets someone choose a folder; null when they did not. */
export async function pickFolder(title: string, from: string = ""): Promise<string | null> {
  const chosen: string | string[] | null = await open({ directory: true, multiple: false, title, ...(from === "" ? {} : { defaultPath: from }) });
  return typeof chosen === "string" ? chosen : null;
}

/** Where the next repository probably goes: into the folder used last, otherwise beside the repository that was open last. */
export function likelyParentFolder(last: string, repositories: readonly RepositoryEntry[]): string {
  if (last !== "") return last;
  const newest: RepositoryEntry | undefined = [...repositories].sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0))[0];
  return newest === undefined ? "" : splitPath(newest.path).parent;
}

const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

/** Why a folder cannot have this name, or null when it can (or when nothing was typed yet). */
export function folderNameProblem(name: string): string | null {
  const trimmed: string = name.trim();
  if (trimmed === "") return null;
  if (trimmed === "." || trimmed === "..") return "Use a real folder name.";
  if (/[\\/:*?"<>|\0]/.test(trimmed)) return 'A folder name cannot contain \\ / : * ? " < > |';
  if (trimmed.endsWith(".")) return "A folder name cannot end with a dot.";
  if (WINDOWS_RESERVED_NAME.test(trimmed)) return `"${trimmed}" is a reserved name on Windows.`;
  return null;
}

/** The path of a new folder: its parent plus the name, using the parent's separator. */
export function joinPath(parent: string, name: string): string {
  const separator: string = parent.includes("\\") ? "\\" : "/";
  return `${parent.replace(/[/\\]+$/, "")}${separator}${name.trim()}`;
}

/** "D:\code\app" is the folder "app" in "D:\code". */
export function splitPath(path: string): { parent: string; name: string } {
  const plain: string = path.replace(/[/\\]+$/, "");
  const at: number = Math.max(plain.lastIndexOf("/"), plain.lastIndexOf("\\"));
  if (at < 0) return { parent: path, name: "" };
  const parent: string = plain.slice(0, at);
  // The top of a drive is written with its separator.
  const top: boolean = parent === "" || /^[A-Za-z]:$/.test(parent);
  return { parent: top ? plain.slice(0, at + 1) : parent, name: plain.slice(at + 1) };
}
