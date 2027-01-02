import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { contrastRatio } from "./contrast";

// Read the real stylesheet; Vitest's CSS handling would strip a `?raw` import.
const css: string = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "tokens.css"), "utf8");

type Tokens = Record<string, string>;

/** Extracts the `--rg-*` colours from the block that starts with `selector`. */
function tokensFor(selector: string): Tokens {
  const start: number = css.indexOf(selector);
  if (start < 0) throw new Error(`selector ${selector} not found`);
  const body: string = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  return Object.fromEntries([...body.matchAll(/--rg-([a-z0-9-]+):\s*(#[0-9a-f]{6}|rgb\([^)]*\))\s*;/gi)].map((match) => [match[1] as string, match[2] as string]));
}

const dark: Tokens = tokensFor(':root[data-theme="dark"] {');
const THEMES: Record<string, Tokens> = {
  dark,
  // The deep workspace replaces some colours of the dark theme.
  "dark, deep": { ...dark, ...tokensFor(':root[data-theme="dark"][data-workspace="deep"]') },
  light: tokensFor(':root[data-theme="light"]'),
};

const SURFACES = ["bg", "canvas", "surface", "elevated"] as const;
/** What lies between text and its surface when a row is hovered, chosen or a button. */
const TINTS = ["hover", "selection", "fill", "fill-strong"] as const;
/** Which text is used there: any in rows, plain text in fields, the stronger two on a button under the pointer. */
const ON_TINT: Record<(typeof TINTS)[number], (text: string) => boolean> = {
  hover: () => true,
  selection: () => true,
  fill: (text) => text.startsWith("text") || text === "action",
  "fill-strong": (text) => text === "text" || text === "text-secondary" || text === "action",
};
const TEXT = ["text", "text-secondary", "text-muted", "action", "success", "warning", "danger", "info"] as const;
const REFS = [0, 1, 2, 3, 4, 5] as const;
/** Stops of the pixel atlas. */
const STOPS = Array.from({ length: 12 }, (_, stop) => `orbit-${stop}`);
const LINES = ["border-control", "scroll", "focus", "tick"] as const;
/** Drawn on sheets only, never around them. */
const LANES = ["lane-0", "lane-1", "lane-2", "lane-3", "lane-4", "lane-5", "next"] as const;
const CODE = ["text", "code-keyword", "code-string", "code-comment", "code-function", "code-number", "code-operator"] as const;
/** Everything code can stand on. "word" is what changed inside a line. */
const BEHIND_CODE = ["canvas", "diff-add-bg", "diff-del-bg", "ours-bg", "theirs-bg", "diff-add-word", "diff-del-word", "ours-word", "theirs-word"] as const;
const ON_FILL: ReadonlyArray<readonly [text: string, fill: string]> = [
  ["accent-contrast", "accent"],
  ...STOPS.map((stop) => ["orbit-ink", stop] as const),
  ["accent-contrast", "accent-strong"],
  ["danger-contrast", "danger"],
  ["diff-add-ink", "diff-add-bg"],
  ["diff-del-ink", "diff-del-bg"],
  ["ours", "ours-bg"],
  ["theirs", "theirs-bg"],
  ...REFS.map((lane) => [`ref-ink-${lane}`, `ref-${lane}`] as const),
  // Keys, also under the pointer.
  ["accent-sub", "accent"],
  ["accent-sub", "accent-strong"],
  ["danger-sub", "danger"],
  ...["key", "key-dark"].flatMap((key) => [key, `${key}-hover`].flatMap((face) => [[`${key}-text`, face] as const, [`${key}-sub`, face] as const])),
  // The display, also the parts of it that can be pressed.
  ...["screen", "screen-hover"].flatMap((screen) =>
    ["text", "strong", "pull", "push", "now", "good", "bad"].map((text) => [`screen-${text}`, screen] as const),
  ),
];

/** How far apart two colours look, in OKLab times 100. */
function difference(one: string, other: string): number {
  const [a, b] = [one, other].map((hex) => {
    const [red, green, blue] = [1, 3, 5].map((at) => {
      const value: number = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    const l: number = Math.cbrt(0.4122 * red + 0.5363 * green + 0.0514 * blue);
    const m: number = Math.cbrt(0.2119 * red + 0.6807 * green + 0.1074 * blue);
    const s: number = Math.cbrt(0.0883 * red + 0.2817 * green + 0.63 * blue);
    return [0.2105 * l + 0.7936 * m - 0.0041 * s, 1.978 * l - 2.4286 * m + 0.4506 * s, 0.0259 * l + 0.7828 * m - 0.8087 * s];
  }) as [number[], number[]];
  return 100 * Math.hypot(...a.map((value, index) => value - (b[index] as number)));
}

/** A translucent `rgb(r g b / a)` laid over an opaque colour. */
function over(tint: string, base: string): string {
  const [r, g, b, alpha] = (tint.match(/[\d.]+/g) ?? []).map(Number) as [number, number, number, number];
  const value: number = Number.parseInt(base.slice(1), 16);
  const below: readonly number[] = [(value >> 16) & 255, (value >> 8) & 255, value & 255];
  return `#${[r, g, b].map((channel, index) => Math.round(channel * alpha + (below[index] as number) * (1 - alpha)).toString(16).padStart(2, "0")).join("")}`;
}

describe.each(Object.entries(THEMES))("contrast in the %s theme", (_name, tokens) => {
  const colour = (name: string): string => {
    const value: string | undefined = tokens[name];
    if (value === undefined) throw new Error(`--rg-${name} is missing`);
    return value;
  };
  /** All pairs below the limit, so that one run names every problem. */
  const failures = (pairs: ReadonlyArray<readonly [label: string, a: string, b: string]>, least: number): string[] =>
    pairs.map(([label, a, b]) => ({ label, ratio: contrastRatio(a, b) })).filter(({ ratio }) => ratio < least).map(({ label, ratio }) => `${label}: ${ratio.toFixed(2)}`);

  it("reads on every surface, also hovered, chosen and on buttons", () => {
    const pairs = SURFACES.flatMap((surface) =>
      [...TEXT, "ours", "theirs"].flatMap((text) => [
        [`${text} on ${surface}`, colour(text), colour(surface)] as const,
        ...TINTS.filter((tint) => ON_TINT[tint](text)).map((tint) => [`${text} on ${surface} with ${tint}`, colour(text), over(colour(tint), colour(surface))] as const),
      ]),
    );
    expect(failures(pairs, 4.5)).toEqual([]);
  });

  it("reads as code wherever code stands", () => {
    const pairs = BEHIND_CODE.flatMap((behind) => CODE.map((code) => [`${code} on ${behind}`, colour(code), colour(behind)] as const));
    // Line numbers stand beside the words.
    const numbers = BEHIND_CODE.filter((behind) => !behind.endsWith("-word")).map((behind) => [`text-muted on ${behind}`, colour("text-muted"), colour(behind)] as const);
    expect(failures([...pairs, ...numbers], 4.5)).toEqual([]);
  });

  it("reads on its own fill", () => {
    expect(failures(ON_FILL.map(([text, fill]) => [`${text} on ${fill}`, colour(text), colour(fill)] as const), 4.5)).toEqual([]);
  });

  it("shows who committed on the squares of the display", () => {
    expect(failures(REFS.map((person) => [`person-${person}`, colour(`screen-person-${person}`), colour("screen")] as const), 3)).toEqual([]);
    // The squares are small: people have to look further apart there than on a large area.
    const alike = REFS.flatMap((one) => REFS.filter((other) => other > one).map((other) => [one, other, difference(colour(`screen-person-${one}`), colour(`screen-person-${other}`))] as const));
    expect(alike.filter(([, other, apart]) => apart < (other < 3 ? 25 : 15))).toEqual([]);
  });

  it("shows the lines of the history, borders of fields, ticks, scrollbars and where the keyboard is", () => {
    const pairs = SURFACES.flatMap((surface) =>
      [...LINES, ...(surface === "bg" ? [] : LANES)].map((line) => [`${line} on ${surface}`, colour(line), colour(surface)] as const),
    );
    expect(failures(pairs, 3)).toEqual([]);
  });

  it("shows the lines of the pixel atlas on their edge, whatever scenery is behind them", () => {
    const pairs = ["orbit-edge", "surface", "canvas"].flatMap((behind) => STOPS.map((stop) => [`${stop} on ${behind}`, colour(stop), colour(behind)] as const));
    expect(failures(pairs, 3)).toEqual([]);
  });
});
