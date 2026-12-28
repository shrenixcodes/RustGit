import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { motionDuration, wholePixelEasing, withoutTransitions } from "./motion";

const root: HTMLElement = document.documentElement;

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(root, "animate");
  root.removeAttribute("data-motion");
  root.removeAttribute("data-theme");
  root.removeAttribute("style");
});

describe("motionDuration", () => {
  it.each([
    ["system", false, 120],
    ["system", true, 0],
    ["full", true, 120],
    ["reduce", false, 0],
  ])("setting %s, system asks for reduced motion: %s", (setting, reduced, expected) => {
    vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
    Object.assign(root, { animate: vi.fn() });
    root.dataset.motion = setting;
    root.style.setProperty("--rg-duration-fast", "120ms");
    expect(motionDuration("fast")).toBe(expected);
  });
});

describe("wholePixelEasing", () => {
  /** A browser whose curve is `1 - (1 - t)²`. */
  function browser(knowsSteps: boolean): void {
    vi.stubGlobal("CSS", { supports: () => knowsSteps });
    vi.stubGlobal("KeyframeEffect", class {
      constructor(_target: null, _frames: null, readonly timing: { duration: number }) {}
    });
    vi.stubGlobal("Animation", class {
      currentTime = 0;
      readonly effect: { getComputedTiming: () => { progress: number } };
      constructor(effect: { timing: { duration: number } }) {
        this.effect = { getComputedTiming: () => ({ progress: 1 - (1 - this.currentTime / effect.timing.duration) ** 2 }) };
      }
    });
    root.style.setProperty("--rg-ease-out", "cubic-bezier(0.5, 1, 1, 1)");
  }

  it.each([
    [1, 486],
    [1.5, -35],
    [1.25, 36],
  ])("on a screen of %s pixels per px, a way of %s px stops on whole pixels only", (ratio, distance) => {
    browser(true);
    vi.stubGlobal("devicePixelRatio", ratio);
    const easing: string = wholePixelEasing(120)(distance);
    const stops: string[] = /^linear\((.*), 1\)$/.exec(easing)?.[1]?.split(", ") ?? [];
    expect(stops).toHaveLength(30);
    const left: number[] = stops.map((stop) => (1 - Number(stop.split(" ")[0])) * Math.abs(distance) * ratio);
    // The very first one is where it stands before it moves.
    for (const pixels of left.slice(1)) expect(Math.abs(pixels - Math.round(pixels))).toBeLessThan(0.01);
    expect(left).toEqual([...left].sort((a, b) => b - a));
    expect(stops[0]).toMatch(/^0 0% /);
    expect(stops.at(-1)).toMatch(/ 100%$/);
  });

  it("follows the plain curve where the browser knows no steps, and where nothing moves", () => {
    browser(false);
    expect(wholePixelEasing(120)(400)).toBe("cubic-bezier(0.5, 1, 1, 1)");
    browser(true);
    expect(wholePixelEasing(120)(0)).toBe("cubic-bezier(0.5, 1, 1, 1)");
  });
});

describe("withoutTransitions", () => {
  it("applies the change while transitions are off, and turns them on again", () => {
    let off = false;
    withoutTransitions(root, () => {
      off = root.hasAttribute("data-switching");
      root.dataset.theme = "light";
    });
    expect([off, root.dataset.theme, root.hasAttribute("data-switching")]).toEqual([true, "light", false]);
  });
});

describe("one rhythm", () => {
  const files: string[] = readdirSync("src", { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith(".tsx") && !path.endsWith(".test.tsx"));

  it("has no transition-all, fixed duration or second curve in a class name", () => {
    const offenders: string[] = files.filter((path) => /\btransition-all\b|(?<![\w-])duration-\d|(?<![\w-])ease-(?:in|out|in-out|linear)(?=[\s"`])/.test(readFileSync(join("src", path), "utf8")));
    expect(offenders).toEqual([]);
  });

  it("defines the tokens in one place", () => {
    expect(readFileSync("src/styles/index.css", "utf8")).not.toMatch(/--rg-(?:duration|ease)[\w-]*\s*:/);
  });
});
