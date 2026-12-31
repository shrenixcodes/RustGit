import type { DiffHunk, DiffLine } from "../../services/types";

/**
 * Colours for code in diffs. A grammar per language would weigh more than the
 * rest of the app, so this knows only what the eye looks for: comments,
 * strings, keywords, calls and numbers. Whatever it does not recognise stays
 * in the colour of plain text.
 */

export type TokenKind = "keyword" | "string" | "comment" | "function" | "number" | "operator";

/** A piece of a line that has a colour of its own. */
export interface Token {
  start: number;
  end: number;
  kind: TokenKind;
}

/** A comment or string that goes on in the next line, and what ends it. */
type Open = { kind: "comment" | "string"; close: string } | null;

type Block = readonly [open: string, close: string, kind: "comment" | "string"];

/** How a language is written; everything is the source of a regular expression, except the lists of words. */
interface Recipe {
  /** What starts a comment that runs to the end of the line. */
  comment?: string;
  /** Marks around something that can run over several lines. */
  blocks?: readonly Block[];
  string?: string;
  /** Keywords that are not words: preprocessor lines, headings, tags. */
  special?: string;
  /** Keys, properties and decorators, in the colour of calls. */
  name?: string;
  /** Numbers that do not look like one, such as colours. */
  number?: string;
  word?: string;
  keywords?: string;
  /** Words that also serve as names: keywords only in front of another word or a bracket. */
  soft?: string;
  anyCase?: boolean;
  /** Text and markup: words, numbers and signs mean nothing. */
  prose?: boolean;
}

export interface Language {
  pattern: RegExp;
  blocks: ReadonlyMap<string, NonNullable<Open>>;
  keywords: ReadonlySet<string>;
  soft: ReadonlySet<string>;
  anyCase: boolean;
}

const DOUBLE = String.raw`"(?:\\.|[^"\\])*"`;
/** Not after a letter: that is an apostrophe. */
const SINGLE = String.raw`(?<![\p{L}\p{N}])'(?:\\.|[^'\\])*'`;
const QUOTES = `${DOUBLE}|${SINGLE}`;
/** `'x'`, but not a lifetime such as `'a`. */
const CHARACTER = String.raw`'(?:\\[^']+|[^\\'])'`;
const NUMBER = String.raw`\b(?:0[xobXOB][\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)\w*`;
const WORD = String.raw`[\p{L}_$][\p{L}\p{N}_$]*`;
const OPERATOR = String.raw`[=+\-*/<>!&|^%~?:]+`;
/** Only at the start of a line or after a space. */
const HASH = String.raw`(?<!\S)#`;

const words = (text: string | undefined): ReadonlySet<string> => new Set(text?.split(" "));

function build(recipe: Recipe): Language {
  const blocks: readonly Block[] = recipe.blocks ?? [];
  const parts: Array<string | false | undefined> = [
    blocks.length > 0 && `(?<open>${blocks.map(([open]) => open.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")).join("|")})`,
    recipe.comment && `(?<comment>(?:${recipe.comment}).*)`,
    recipe.special && `(?<keyword>${recipe.special})`,
    recipe.name && `(?<function>${recipe.name})`,
    recipe.string && `(?<string>${recipe.string})`,
    recipe.number && `(?<number>${recipe.number}|${NUMBER})`,
    !recipe.prose && !recipe.number && `(?<number>${NUMBER})`,
    !recipe.prose && `(?<word>${recipe.word ?? WORD})`,
    !recipe.prose && `(?<operator>${OPERATOR})`,
  ];
  return {
    pattern: new RegExp(parts.filter(Boolean).join("|"), recipe.anyCase === true ? "giu" : "gu"),
    blocks: new Map(blocks.map(([open, close, kind]) => [open, { kind, close }])),
    keywords: words(recipe.keywords),
    soft: words(recipe.soft),
    anyCase: recipe.anyCase === true,
  };
}

const SLASHES = { comment: "//", blocks: [["/*", "*/", "comment"]], string: QUOTES } as const satisfies Recipe;
const TEXT_BLOCK: Block = ['"""', '"""', "string"];
const SHARED =
  "break case catch class const continue default do else enum extends false final finally for goto if implements import in instanceof interface new null package private protected public return static super switch this throw throws true try var void while";

const RECIPES: Record<string, Recipe> = {
  "js jsx mjs cjs ts tsx mts cts vue svelte astro": {
    ...SLASHES,
    blocks: [...SLASHES.blocks, ["`", "`", "string"], ["<!--", "-->", "comment"]],
    name: String.raw`@[\w.]+`,
    keywords: `${SHARED} abstract as async await debugger declare delete export function let readonly satisfies typeof undefined with yield`,
    soft: "from get infer is keyof namespace of override set type",
  },
  "java kt kts scala groovy gradle dart swift": {
    ...SLASHES,
    blocks: [...SLASHES.blocks, TEXT_BLOCK],
    name: String.raw`@[\w.]+`,
    keywords: `${SHARED} abstract actor as associatedtype async await boolean byte char companion data deinit double else extension fileprivate float fun func guard init inline int internal is lateinit lazy let long mutating nil object open operator override protocol record rethrows sealed self short some struct suspend synchronized throwing trait typealias val weak when where`,
    soft: "by get library part set type yield",
  },
  "c h cc cpp cxx hpp hh cs m mm ino glsl vert frag hlsl wgsl": {
    ...SLASHES,
    special: String.raw`^\s*#\s*\w+`,
    keywords: `${SHARED} abstract as async auto await base bool byte char constexpr decimal delegate delete double event explicit export extern fixed float foreach friend inline int internal is lock long mutable namespace noexcept nullptr object operator out override params readonly record ref register sealed short signed sizeof string struct template typedef typename uint union unsafe unsigned using virtual volatile where`,
    soft: "get init set value when yield",
  },
  go: {
    ...SLASHES,
    blocks: [...SLASHES.blocks, ["`", "`", "string"]],
    keywords: "break case chan const continue default defer else fallthrough false for func go goto if import interface iota map nil package range return select struct switch true type var",
  },
  rs: {
    ...SLASHES,
    blocks: [...SLASHES.blocks, ['r#"', '"#', "string"]],
    string: `${DOUBLE}|${CHARACTER}`,
    name: String.raw`#!?\[[^\]]*\]`,
    keywords:
      "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while",
  },
  "php phtml": {
    ...SLASHES,
    comment: "//|#(?!\\[)",
    keywords: `${SHARED} abstract and array as clone declare echo elseif empty endforeach endif exit extends fn foreach function global include include_once instanceof insteadof isset list match namespace or print readonly require require_once trait unset use xor yield`,
  },
  "py pyi pyw": {
    comment: "#",
    blocks: [TEXT_BLOCK, ["'''", "'''", "string"]],
    string: String.raw`\b[rbfuRBFU]{1,2}(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|${QUOTES}`,
    name: String.raw`^\s*@[\w.]+`,
    keywords:
      "and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return self True try while with yield",
    soft: "case match type",
  },
  "rb rake gemspec ex exs jl r pl pm cr nim": {
    comment: HASH,
    string: QUOTES,
    keywords:
      "alias and begin break case catch class const continue def defmodule defp defstruct do else elsif end ensure export extend false FALSE false fn for foreach function global if import in include let local macro module my next nil NULL not or our package proc raise redo repeat require rescue retry return self struct sub super then true TRUE undef unless until use using when where while with yield",
  },
  "sh bash zsh fish env envrc": {
    comment: String.raw`(?<![^\s;])#`,
    string: QUOTES,
    keywords: "alias break case cd continue do done echo elif else esac exec exit export false fi for function if in local readonly return set shift source test then trap true unset until while",
  },
  "ps1 psm1 psd1": {
    comment: "#",
    blocks: [["<#", "#>", "comment"]],
    string: `${DOUBLE}|${SINGLE}`,
    word: String.raw`[\p{L}_][\p{L}\p{N}_-]*`,
    keywords: "begin break catch class continue do else elseif end enum exit filter finally for foreach from function if in param process return switch throw trap try until using while",
    anyCase: true,
  },
  "bat cmd": {
    comment: String.raw`^\s*(?:@?rem\b|::)`,
    keywords: "call cd copy defined del do echo else endlocal errorlevel exist exit for goto if in mkdir not off on pause rmdir set setlocal shift start",
    anyCase: true,
  },
  sql: {
    comment: "--",
    blocks: SLASHES.blocks,
    string: SINGLE,
    keywords:
      "add all alter and as asc autoincrement begin between by cascade case check collate column commit constraint create cross default delete desc distinct drop else end except exists explain foreign from full group having if in index inner insert intersect into is join key left like limit not null offset on or order outer pragma primary references returning right rollback select set table then transaction trigger union unique update using values view when where with",
    anyCase: true,
  },
  lua: {
    comment: "--(?!\\[\\[)",
    blocks: [["--[[", "]]", "comment"]],
    string: QUOTES,
    keywords: "and break do else elseif end false for function goto if in local nil not or repeat return then true until while",
  },
  css: { blocks: SLASHES.blocks },
  "scss less styl": { blocks: SLASHES.blocks, comment: "(?<!:)//" },
  "json jsonc json5 webmanifest": { ...SLASHES, name: String.raw`"(?:\\.|[^"\\])*"(?=\s*:)`, keywords: "false null true" },
  "yml yaml": {
    comment: HASH,
    string: QUOTES,
    name: String.raw`^[\s-]*[\w./$-]+(?=:(?:\s|$))`,
    keywords: "false no null off on true yes",
  },
  "toml ini cfg conf properties editorconfig gitconfig gitmodules npmrc desktop service lock": {
    comment: String.raw`(?<!\S)[#;]`,
    string: QUOTES,
    special: String.raw`^\s*\[.*\]\s*$`,
    name: String.raw`^\s*[\w."-]+(?=\s*=)`,
    keywords: "false true",
  },
  "gitignore gitattributes dockerignore prettierignore": { comment: "^#", prose: true },
  dockerfile: {
    comment: String.raw`^\s*#`,
    string: QUOTES,
    special: String.raw`^\s*(?:ADD|ARG|CMD|COPY|ENTRYPOINT|ENV|EXPOSE|FROM|HEALTHCHECK|LABEL|ONBUILD|RUN|SHELL|STOPSIGNAL|USER|VOLUME|WORKDIR)\b`,
  },
  "makefile mk cmake cmakelists.txt": { comment: "#", string: DOUBLE, name: String.raw`^[\w./%$()-]+(?=\s*:(?!=))`, keywords: "define else endef endif export ifdef ifeq ifndef ifneq include" },
  "html htm xml svg xhtml xaml csproj props targets plist resx wxs": {
    blocks: [["<!--", "-->", "comment"]],
    special: String.raw`<[/!?]?[\p{L}][\w:.-]*|[/?]?>`,
    name: String.raw`[\w:@.-]+(?==["'])`,
    string: String.raw`(?<==)(?:"[^"]*"|'[^']*')`,
    prose: true,
  },
  "md mdx markdown": {
    blocks: [["```", "```", "string"], ["<!--", "-->", "comment"]],
    special: String.raw`^#{1,6}\s.*|^\s*(?:[-*+]|\d+\.)(?=\s)|^>`,
    string: "`[^`]+`",
    prose: true,
  },
};

/** Stylesheets share everything but their comments. */
for (const key of ["css", "scss less styl"]) {
  Object.assign(RECIPES[key] as Recipe, {
    string: QUOTES,
    special: String.raw`@[\w-]+|![\w-]+`,
    name: String.raw`(?:^|(?<=[{;]))\s*[\w-]+(?=\s*:\s)|--[\w-]+`,
    number: String.raw`#[\da-fA-F]{3,8}\b`,
    word: String.raw`[\p{L}_-][\w-]*`,
  } satisfies Recipe);
}

/** Recipe by file ending or by whole name in lower case. */
const recipes: ReadonlyMap<string, Recipe> = new Map(Object.entries(RECIPES).flatMap(([names, recipe]) => names.split(" ").map((name) => [name, recipe] as const)));
/** Extensionless tool filenames whose stem still selects the language when suffixed (e.g., `Dockerfile.dev`). */
const STEM_RECIPES: ReadonlySet<string> = new Set([
  "dockerfile",
  "makefile",
  "env",
  "envrc",
  "gitignore",
  "gitattributes",
  "dockerignore",
  "prettierignore",
  "editorconfig",
  "gitconfig",
  "gitmodules",
  "npmrc",
]);
const languages: Map<Recipe, Language | null> = new Map();

/** The language of a file, by its name; null when it is not known. */
export function languageOf(path: string): Language | null {
  const slash: number = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const name: string = path.slice(slash + 1).toLowerCase();
  const bare: string = name.replace(/^\./, "");
  const dot: number = name.lastIndexOf(".");
  const ext: string = dot >= 0 ? name.slice(dot + 1) : "";
  const stem: string = bare.split(".")[0] ?? "";
  const recipe: Recipe | undefined =
    recipes.get(bare) ??
    (ext !== "" ? recipes.get(ext) : undefined) ??
    (STEM_RECIPES.has(stem) ? recipes.get(stem) : undefined);
  if (recipe === undefined) return null;
  let language: Language | null | undefined = languages.get(recipe);
  if (language === undefined) {
    try {
      language = build(recipe);
    } catch {
      // The webview of an old system can lack parts of regular expressions; code is plain there.
      language = null;
    }
    languages.set(recipe, language);
  }
  return language;
}

/** Longer lines are generated or minified: colours would only cost time there. */
const LONGEST_LINE = 1_000;

/** End of an opened string or comment, behind its closing mark; -1 when it goes on in the next line. */
function closedAt(text: string, from: number, close: string): number {
  for (let at: number = text.indexOf(close, from); at >= 0; at = text.indexOf(close, at + 1)) {
    let escapes = 0;
    while (text[at - 1 - escapes] === "\\") escapes += 1;
    if (escapes % 2 === 0) return at + close.length;
  }
  return -1;
}

const SOFT_NEXT = /\s+[\p{L}\p{N}_{*["'(]/yu;

function tokenKindOf(groups: Partial<Record<TokenKind, string>>): TokenKind {
  if (groups.comment !== undefined) return "comment";
  if (groups.keyword !== undefined) return "keyword";
  if (groups.function !== undefined) return "function";
  if (groups.string !== undefined) return "string";
  if (groups.number !== undefined) return "number";
  return "operator";
}

/** Finds the closing `}` of `${...}` starting at `openBrace`, skipping nested strings, templates, and braces. */
function findInterpolationEnd(text: string, openBrace: number): number {
  let depth = 1;
  let k: number = openBrace + 1;
  while (k < text.length) {
    const ch: string = text[k] as string;
    if (ch === "\\") {
      k += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      k += 1;
      while (k < text.length) {
        if (text[k] === "\\") k += 2;
        else if (text[k++] === ch) break;
      }
      continue;
    }
    if (ch === "`") {
      k += 1;
      while (k < text.length) {
        if (text[k] === "\\") {
          k += 2;
        } else if (text[k] === "$" && text[k + 1] === "{") {
          const nestedEnd: number = findInterpolationEnd(text, k + 1);
          if (nestedEnd < 0) return -1;
          k = nestedEnd + 1;
        } else if (text[k++] === "`") {
          break;
        }
      }
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return k;
    }
    k += 1;
  }
  return -1;
}

/** Scans a template literal from `start` (with or without opening `` ` ``), returning tokens and closing index or -1. */
function scanTemplate(
  text: string,
  start: number,
  hasOpeningBacktick: boolean,
  language: Language,
): { tokens: Token[]; end: number } {
  const tokens: Token[] = [];
  let stringStart: number = start;
  let i: number = start + (hasOpeningBacktick ? 1 : 0);
  while (i < text.length) {
    if (text[i] === "\\") {
      i += 2;
      continue;
    }
    if (text[i] === "`") {
      tokens.push({ start: stringStart, end: i + 1, kind: "string" });
      return { tokens, end: i + 1 };
    }
    if (text[i] === "$" && text[i + 1] === "{") {
      const closeBrace: number = findInterpolationEnd(text, i + 1);
      if (closeBrace >= 0) {
        tokens.push({ start: stringStart, end: i + 2, kind: "string" });
        const { lastIndex } = language.pattern;
        for (const token of tokenize(text.slice(i + 2, closeBrace), language).tokens) {
          tokens.push({ ...token, start: token.start + i + 2, end: token.end + i + 2 });
        }
        language.pattern.lastIndex = lastIndex;
        stringStart = closeBrace;
        i = closeBrace + 1;
        continue;
      }
      i += 2;
      continue;
    }
    i += 1;
  }
  if (text.length > stringStart) tokens.push({ start: stringStart, end: text.length, kind: "string" });
  return { tokens, end: -1 };
}

/** Splits one line; `open` is what an earlier line left open. */
export function tokenize(text: string, language: Language, open: Open = null): { tokens: Token[]; open: Open } {
  const tokens: Token[] = [];
  if (text.length > LONGEST_LINE) return { tokens, open };
  let from = 0;
  if (open !== null) {
    if (open.close === "`") {
      const scanned = scanTemplate(text, 0, false, language);
      if (scanned.end < 0) return { tokens: scanned.tokens, open };
      tokens.push(...scanned.tokens);
      from = scanned.end;
    } else {
      from = closedAt(text, 0, open.close);
      if (from < 0) return { tokens: text === "" ? tokens : [{ start: 0, end: text.length, kind: open.kind }], open };
      tokens.push({ start: 0, end: from, kind: open.kind });
    }
  }
  const { pattern, blocks, keywords, soft, anyCase } = language;
  pattern.lastIndex = from;
  for (let match: RegExpExecArray | null = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    const start: number = match.index;
    const found: string = match[0];
    let end: number = start + found.length;
    const groups = match.groups as Partial<Record<TokenKind | "open" | "word", string>>;
    if (groups.word !== undefined) {
      const word: string = anyCase ? found.toLowerCase() : found;
      const property: boolean = text[start - 1] === "." && text[start - 2] !== ".";
      let isSoft = false;
      if (!property && soft.has(word)) {
        SOFT_NEXT.lastIndex = end;
        isSoft = SOFT_NEXT.test(text);
      }
      const kind: TokenKind | null =
        !property && (keywords.has(word) || isSoft)
          ? "keyword"
          : text[end] === "(" || (text[end] === "!" && text[end + 1] === "(")
            ? "function"
            : null;
      if (kind !== null) tokens.push({ start, end, kind });
      continue;
    }
    if (groups.open !== undefined) {
      const block = blocks.get(found) as NonNullable<Open>;
      if (block.close === "`") {
        const scanned = scanTemplate(text, start, true, language);
        if (scanned.end < 0) return { tokens: [...tokens, ...scanned.tokens], open: block };
        tokens.push(...scanned.tokens);
        pattern.lastIndex = scanned.end;
        continue;
      }
      end = closedAt(text, end, block.close);
      if (end < 0) return { tokens: [...tokens, { start, end: text.length, kind: block.kind }], open: block };
      tokens.push({ start, end, kind: block.kind });
      pattern.lastIndex = end;
      continue;
    }
    tokens.push({ start, end, kind: tokenKindOf(groups) });
  }
  return { tokens, open: null };
}

const PLAIN: readonly Token[] = [];

/** How far a hunk is split. Its lines before and after the change are two texts, each with its own open comments. */
interface Progress {
  lines: Token[][];
  before: Open;
  after: Open;
}
const progress: WeakMap<DiffHunk, Progress> = new WeakMap();

/** A hunk can begin in the middle of a comment: then the comment ends before another one starts. */
function openAtStart(hunk: DiffHunk, language: Language): Open {
  for (const [mark, block] of language.blocks) {
    if (block.close === mark || block.kind !== "comment") continue;
    for (const { content } of hunk.lines) {
      if (!content.includes(mark) && !content.includes(block.close)) continue;
      const { tokens, open } = tokenize(content, language, null);
      const insideLiteralOrComment = (pos: number): boolean =>
        tokens.some((token) => (token.kind === "string" || token.kind === "comment") && pos >= token.start && pos < token.end);
      let closeAt: number = content.indexOf(block.close);
      while (closeAt >= 0 && insideLiteralOrComment(closeAt)) {
        closeAt = content.indexOf(block.close, closeAt + 1);
      }
      const openToken: Token | undefined = tokens.find((token) => token.kind === "comment" && content.startsWith(mark, token.start));
      const openAt: number = openToken?.start ?? (open === block ? content.indexOf(mark) : -1);
      if (closeAt >= 0 && (openAt < 0 || closeAt < openAt)) return block;
      if (openAt >= 0) break;
    }
  }
  return null;
}

const texts: WeakMap<readonly string[], { tokens: Token[][]; open: Open }> = new WeakMap();

/** Tokens of one line of a whole text, which is split from its beginning as far as it is shown. */
export function tokensOfLine(lines: readonly string[], index: number, language: Language | null): readonly Token[] {
  if (language === null) return PLAIN;
  let state = texts.get(lines);
  if (state === undefined) texts.set(lines, (state = { tokens: [], open: null }));
  while (state.tokens.length <= index && state.tokens.length < lines.length) {
    const { tokens, open } = tokenize(lines[state.tokens.length] as string, language, state.open);
    state.tokens.push(tokens);
    state.open = open;
  }
  return state.tokens[index] ?? PLAIN;
}

/** Tokens of one line of a hunk. Lines are split when they are first shown, and only once. */
export function tokensOf(hunk: DiffHunk, lineIndex: number, language: Language | null): readonly Token[] {
  if (language === null) return PLAIN;
  let state: Progress | undefined = progress.get(hunk);
  if (state === undefined) {
    const open: Open = openAtStart(hunk, language);
    progress.set(hunk, (state = { lines: [], before: open, after: open }));
  }
  while (state.lines.length <= lineIndex && state.lines.length < hunk.lines.length) {
    const { kind, content } = hunk.lines[state.lines.length] as DiffLine;
    const { tokens, open } = tokenize(content, language, kind === "delete" ? state.before : state.after);
    state.lines.push(tokens);
    if (kind === "context") state.before = state.before === state.after ? open : tokenize(content, language, state.before).open;
    if (kind === "delete") state.before = open;
    else state.after = open;
  }
  return state.lines[lineIndex] ?? PLAIN;
}
