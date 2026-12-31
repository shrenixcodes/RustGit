import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RepositoryEntry } from "./types";

const openMock = vi.fn();
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: (...args: unknown[]) => openMock(...args) }));

const { folderNameProblem, joinPath, likelyParentFolder, pickFolder, splitPath } = await import("./folders");

const entry = (path: string, lastOpenedAt: number | null): RepositoryEntry => ({ id: 1, name: "x", path, pinned: false, addedAt: 1, lastOpenedAt });

beforeEach(() => {
  openMock.mockReset();
});

describe("folders", () => {
  it("accepts ordinary names and says what is wrong with the others", () => {
    for (const name of ["my-project", "with space", "ünïcode", ".config", "console", "com10", ""]) expect(folderNameProblem(name)).toBeNull();
    for (const name of ["..", ".", "a/b", "a\\b", "what?", "name.", "CON", "nul", "COM1", "lpt9", "aux.txt"]) expect(folderNameProblem(name)).not.toBeNull();
  });

  it("puts a folder into its parent, and takes it out again", () => {
    expect(joinPath("C:\\code\\", " app ")).toBe("C:\\code\\app");
    expect(joinPath("/home/me", "app")).toBe("/home/me/app");
    expect(joinPath("C:\\", "app")).toBe("C:\\app");
    expect(joinPath("/", "app")).toBe("/app");
    expect(splitPath("C:\\code\\app\\")).toEqual({ parent: "C:\\code", name: "app" });
    expect(splitPath("C:\\app")).toEqual({ parent: "C:\\", name: "app" });
    expect(splitPath("/app")).toEqual({ parent: "/", name: "app" });
    expect(splitPath("/home/me/app")).toEqual({ parent: "/home/me", name: "app" });
  });

  it("proposes the folder that was used last, and before that the one the newest repository is in", () => {
    expect(likelyParentFolder("", [])).toBe("");
    const known = [entry("D:/old/one", 5), entry("D:/code/two", 9), entry("D:/never/three", null)];
    expect(likelyParentFolder("", known)).toBe("D:/code");
    expect(likelyParentFolder("E:\\work", known)).toBe("E:\\work");
  });

  it("gives back the chosen folder, or null when the dialog was closed", async () => {
    openMock.mockResolvedValueOnce("D:/code");
    expect(await pickFolder("Where?", "D:/")).toBe("D:/code");
    expect(openMock).toHaveBeenCalledWith({ directory: true, multiple: false, title: "Where?", defaultPath: "D:/" });
    openMock.mockResolvedValueOnce(null);
    expect(await pickFolder("Where?")).toBeNull();
    expect(openMock).toHaveBeenLastCalledWith({ directory: true, multiple: false, title: "Where?" });
  });
});
