import { describe, expect, it } from "vitest";
import type { DiffHunk, DiffLine } from "../../services/types";
import { languageOf, tokenize, tokensOf, type Language, type Token } from "./highlight";

const language = (path: string): Language => {
  const found: Language | null = languageOf(path);
  if (found === null) throw new Error(`no language for ${path}`);
  return found;
};
/** "kind:text" of every coloured piece. */
const read = (text: string, tokens: readonly Token[]): string[] => tokens.map(({ start, end, kind }) => `${kind}:${text.slice(start, end)}`);
const split = (path: string, text: string): string[] => read(text, tokenize(text, language(path)).tokens);

describe("languageOf", () => {
  it("goes by the ending, by the whole name, and by the first part of the name", () => {
    expect(languageOf("src/app.tsx")).toBe(languageOf("lib/util.js"));
    expect(languageOf("src\\app.tsx")).toBe(languageOf("src/app.tsx"));
    expect(languageOf("deploy/Dockerfile")).not.toBeNull();
    expect(languageOf("Dockerfile.dev")).toBe(languageOf("Dockerfile"));
    expect(languageOf("Makefile.in")).toBe(languageOf("Makefile"));
    expect(languageOf("CMakeLists.txt")).toBe(languageOf("Makefile"));
    expect(languageOf(".gitignore")).not.toBeNull();
    expect(languageOf("LICENSE")).toBeNull();
    expect(languageOf("photo.png")).toBeNull();
    for (const plain of ["go.txt", "rs.log", "py.notes", "css.map", "c.bak"]) {
      expect(languageOf(plain)).toBeNull();
    }
  });
});

describe("tokenize", () => {
  it("knows keywords, calls, strings, numbers and signs", () => {
    expect(split("a.ts", 'const limit = Number(req.query.limit ?? 50); // all')).toEqual([
      "keyword:const",
      "operator:=",
      "function:Number",
      "operator:??",
      "number:50",
      "comment:// all",
    ]);
    expect(split("a.rs", "fn first<'a>(items: &'a [u8]) -> char { 'x' }")).toEqual(["keyword:fn", "operator:<", "operator:>", "operator::", "operator:&", "operator:->", "string:'x'"]);
    expect(split("a.py", "@cache")).toEqual(["function:@cache"]);
    expect(split("a.py", 'return f"{name}" if name else None')).toEqual(["keyword:return", 'string:f"{name}"', "keyword:if", "keyword:else", "keyword:None"]);
  });

  it("does not take names for keywords, nor an apostrophe for a string", () => {
    expect(split("a.ts", "node.type = props.default")).toEqual(["operator:="]);
    expect(split("a.ts", "{ type: 1, from }")).toEqual(["operator::", "number:1"]);
    expect(split("a.ts", "type Id = string")).toEqual(["keyword:type", "operator:="]);
    expect(split("a.md", "It's the user's `git push` here")).toEqual(["string:`git push`"]);
    expect(split("a.tsx", "<p>Don't stop, it's fine</p>")).not.toContainEqual(expect.stringContaining("string:"));
  });

  it("reads what a template puts in as code, including nested braces, backticks, and continuation lines", () => {
    expect(split("a.ts", "`${count(1)} files in ${dir}`")).toEqual(["string:`${", "function:count", "number:1", "string:} files in ${", "string:}`"]);
    expect(split("a.ts", "`${fn({ a: `inner ${1}` })}`")).toEqual([
      "string:`${",
      "function:fn",
      "operator::",
      "string:`inner ${",
      "number:1",
      "string:}`",
      "string:}`",
    ]);
    const ts: Language = language("a.ts");
    const continued = tokenize("value ${1 + 2} end`", ts, { kind: "string", close: "`" });
    expect(read("value ${1 + 2} end`", continued.tokens)).toEqual(["string:value ${", "number:1", "operator:+", "number:2", "string:} end`"]);
    expect(continued.open).toBeNull();
    expect(split("a.ts", "type          Id = string")).toEqual(["keyword:type", "operator:="]);
    expect(split("Dockerfile", "FROM node:20")).toEqual(["keyword:FROM", "operator::", "number:20"]);
    expect(split("Dockerfile", "from scratch")).toEqual([]);
    expect(split("a.sql", "select 1")).toEqual(["keyword:select", "number:1"]);
  });

  it("splits data files into keys and values", () => {
    expect(split("package.json", '  "private": true,')).toEqual(['function:"private"', "operator::", "keyword:true"]);
    expect(split("ci.yml", "  - name: Build # once")).toEqual(["function:  - name", "operator::", "comment:# once"]);
    expect(split("Cargo.toml", 'version = "1.0"')).toEqual(["function:version", "operator:=", 'string:"1.0"']);
    expect(split("a.css", "  color: #1d2339;")).toEqual(["function:  color", "operator::", "number:#1d2339"]);
    expect(split("a.html", '<a href="x">if this</a>')).toEqual(["keyword:<a", "function:href", 'string:"x"', "keyword:>", "keyword:</a", "keyword:>"]);
  });

  it("carries an open comment or template into the next line", () => {
    const ts: Language = language("a.ts");
    const first = tokenize("call(); /* one", ts);
    expect(read("call(); /* one", first.tokens)).toEqual(["function:call", "comment:/* one"]);
    const second = tokenize("two */ if (x) {", ts, first.open);
    expect(read("two */ if (x) {", second.tokens)).toEqual(["comment:two */", "keyword:if"]);
    expect(second.open).toBeNull();
    expect(tokenize("a \\` b", ts, { kind: "string", close: "`" }).open).not.toBeNull();
  });

  it("leaves very long lines alone", () => {
    expect(tokenize(`const x = "${"a".repeat(2_000)}"`, language("a.js")).tokens).toEqual([]);
  });

  it("covers every line without overlap, whatever it contains", () => {
    const samples: string[] = ["", " ", "'", '"', "`", "\\", "/*", "*/", "/* a */ b /* c", "${", "`${`", "((((", "ä = 'ö' // ü", "\u{1F9F5} let x = 1", "a'b'c", "#", "<!-- x", "```js", "@", "'''", "0x", "1.2.3e", "--[["];
    for (const path of ["a.ts", "a.rs", "a.py", "a.css", "a.md", "a.html", "a.yml", "a.sql", "a.lua", "a.ps1", "a.go", "Makefile", "a.sh", "a.php"]) {
      for (const text of samples) {
        let at = 0;
        for (const token of tokenize(text, language(path)).tokens) {
          expect(token.start).toBeGreaterThanOrEqual(at);
          expect(token.end).toBeGreaterThan(token.start);
          expect(token.end).toBeLessThanOrEqual(text.length);
          at = token.end;
        }
      }
    }
  });
});

describe("tokensOf", () => {
  const line = (kind: DiffLine["kind"], content: string): DiffLine => ({ kind, content, oldLine: null, newLine: null, noNewlineAtEnd: false });
  const hunkOf = (...lines: DiffLine[]): DiffHunk => ({ id: "h", header: "@@", oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines });
  const kinds = (hunk: DiffHunk): string[] => hunk.lines.map((_, index) => [...new Set(tokensOf(hunk, index, language("a.ts")).map((token) => token.kind))].join(" "));

  it("keeps the old and the new text apart", () => {
    const hunk: DiffHunk = hunkOf(line("delete", "/* was a comment"), line("add", "return 1;"), line("context", "return 2;"), line("delete", "end */"), line("add", "return 3;"));
    expect(kinds(hunk)).toEqual(["comment", "keyword number", "keyword number", "comment", "keyword number"]);
  });

  it("sees that a hunk begins inside a comment without false positives from strings or line comments", () => {
    expect(kinds(hunkOf(line("context", " * Says what it does."), line("add", " * if it can"), line("context", " */"), line("context", "return 1;")))).toEqual(["comment", "comment", "comment", "keyword number"]);
    expect(kinds(hunkOf(line("context", "a * b"), line("context", "/* x */")))).toEqual(["operator", "comment"]);
    expect(kinds(hunkOf(line("context", 'const glob = "*/";'), line("context", "return 1;")))).toEqual(["keyword operator string", "keyword number"]);
    expect(kinds(hunkOf(line("context", "// see */"), line("context", "return 1;")))).toEqual(["comment", "keyword number"]);
  });

  it("splits only as far as it has to, and only once", () => {
    const hunk: DiffHunk = hunkOf(...Array.from({ length: 50 }, () => line("add", "return 1;")));
    const tokens = tokensOf(hunk, 3, language("a.ts"));
    expect(tokensOf(hunk, 3, language("a.ts"))).toBe(tokens);
    expect(tokensOf(hunk, 99, language("a.ts"))).toEqual([]);
    expect(tokensOf(hunk, 0, null)).toEqual([]);
  });
});
