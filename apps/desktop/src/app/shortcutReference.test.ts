import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { GLOBAL_SHORTCUTS } from "./shortcutReference";

const globalShortcuts: string = readFileSync(resolve(__dirname, "useGlobalShortcuts.ts"), "utf-8");
const handled: string[] = [...globalShortcuts.matchAll(/shortcut: "([^"]+)"/g)].map((match) => match[1] ?? "");

describe("shortcut reference", () => {
  it("lists exactly what useGlobalShortcuts handles", () => {
    expect(GLOBAL_SHORTCUTS.flatMap((entry) => entry.keys).sort()).toEqual([...handled].sort());
  });
});
