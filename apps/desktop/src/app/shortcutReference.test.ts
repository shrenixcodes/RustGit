import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { GLOBAL_SHORTCUTS } from "./shortcutReference";

const shell: string = readFileSync(resolve(__dirname, "AppShell.tsx"), "utf-8");
const handled: string[] = [...shell.matchAll(/shortcut: "([^"]+)"/g)].map((match) => match[1] ?? "");

describe("shortcut reference", () => {
  it("lists exactly what AppShell handles", () => {
    expect(GLOBAL_SHORTCUTS.flatMap((entry) => entry.keys).sort()).toEqual([...handled].sort());
  });
});
