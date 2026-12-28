import { describe, expect, it } from "vitest";
import { assemble, conflictCount, hasConflictMarkers, lineEnding, parseConflicts, restoreLineEndings, sameConflicts, type BlockResolution, type Choice } from "./conflicts";

const merge = [
  "fn a() {}\n",
  "<<<<<<< HEAD\n",
  "let x = 1;\n",
  "=======\n",
  "let x = 2;\n",
  ">>>>>>> feature\n",
  "fn b() {}\n",
].join("");

const diff3 = [
  "head\r\n",
  "<<<<<<< ours\r\n",
  "A\r\n",
  "||||||| base\r\n",
  "O\r\n",
  "=======\r\n",
  "B\r\n",
  ">>>>>>> theirs\r\n",
].join("");

const pick = (choice: Exclude<Choice, "custom">): Map<number, BlockResolution> => new Map([[0, { choice }]]);
const type = (text: string, from = ""): Map<number, BlockResolution> => new Map([[0, { choice: "custom", typed: { text, from } }]]);

describe("sameConflicts", () => {
  it("sees the same conflicts when Git only calls the sides something else", () => {
    const again: string = merge.replace("<<<<<<< HEAD", "<<<<<<< ours").replace(">>>>>>> feature", ">>>>>>> theirs");
    expect(sameConflicts(parseConflicts(merge), parseConflicts(again))).toBe(true);
    expect(sameConflicts(parseConflicts(merge), parseConflicts(merge.replace("let x = 2;", "let x = 3;")))).toBe(false);
    expect(sameConflicts(parseConflicts(merge), parseConflicts(merge.replace("fn b() {}", "fn c() {}")))).toBe(false);
    expect(sameConflicts(parseConflicts(merge), parseConflicts(`${merge}${merge}`))).toBe(false);
  });
});

describe("parseConflicts", () => {
  it("splits text and conflict blocks with labels", () => {
    expect(parseConflicts(merge)).toEqual([
      { kind: "text", text: "fn a() {}\n" },
      {
        kind: "conflict",
        ours: "let x = 1;\n",
        base: null,
        theirs: "let x = 2;\n",
        oursLabel: "HEAD",
        baseLabel: null,
        theirsLabel: "feature",
        source: "<<<<<<< HEAD\nlet x = 1;\n=======\nlet x = 2;\n>>>>>>> feature\n",
      },
      { kind: "text", text: "fn b() {}\n" },
    ]);
  });

  it("reads diff3 base sections and keeps CRLF", () => {
    const [, block] = parseConflicts(diff3);
    expect(block).toMatchObject({ kind: "conflict", ours: "A\r\n", base: "O\r\n", theirs: "B\r\n", oursLabel: "ours", baseLabel: "base", theirsLabel: "theirs" });
  });

  it("leaves unterminated or look-alike markers as text", () => {
    expect(conflictCount(parseConflicts("<<<<<<< HEAD\nonly ours\n"))).toBe(0);
    expect(conflictCount(parseConflicts("<<<<<<<<< not a marker\n"))).toBe(0);
    expect(parseConflicts("<<<<<<< HEAD\nonly ours\n").map((s) => s.kind === "text" && s.text).join("")).toBe(
      "<<<<<<< HEAD\nonly ours\n",
    );
  });

  it("reads longer markers, as the conflict-marker-size attribute asks for", () => {
    const text = "<<<<<<<<<<<< HEAD\nA\n============\nB\n>>>>>>>>>>>> topic\n";
    expect(parseConflicts(text)).toMatchObject([{ kind: "conflict", ours: "A\n", theirs: "B\n", oursLabel: "HEAD", theirsLabel: "topic" }]);
    expect(hasConflictMarkers(text)).toBe(true);
    expect(assemble(parseConflicts(text), new Map())).toBe(text);
  });

  describe("with headings underlined by seven equals signs", () => {
    const ours = "Title\n\nLicense\n=======\nMIT\n";
    const theirs = "Title\n\nLicense\n=======\nApache-2.0\n";
    const text = "Title\n\n<<<<<<< HEAD\nLicense\n=======\nMIT\n=======\nLicense\n=======\nApache-2.0\n>>>>>>> topic\n";

    it("finds the separator with the help of both sides", () => {
      const [, block] = parseConflicts(text, { ours, theirs });
      expect(block).toMatchObject({ kind: "conflict", ours: "License\n=======\nMIT\n", theirs: "License\n=======\nApache-2.0\n" });
    });

    it("finds it in the diff3 style too", () => {
      const styled = text.replace("MIT\n=======\n", "MIT\n||||||| 1234567\nLicense\n=======\nBSD\n=======\n");
      const [, block] = parseConflicts(styled, { ours, theirs });
      expect(block).toMatchObject({ ours: "License\n=======\nMIT\n", base: "License\n=======\nBSD\n", theirs: "License\n=======\nApache-2.0\n" });
    });

    it("ignores how the lines end", () => {
      const [, block] = parseConflicts(text.replaceAll("\n", "\r\n"), { ours, theirs });
      expect(block).toMatchObject({ ours: "License\r\n=======\r\nMIT\r\n" });
    });

    it("leaves the block as text when no separator fits", () => {
      const segments = parseConflicts(text, { ours: "something else\n", theirs: "again something else\n" });
      expect(conflictCount(segments)).toBe(0);
      expect(hasConflictMarkers(assemble(segments, new Map()))).toBe(true);
    });
  });
});

describe("assemble", () => {
  const segments = parseConflicts(merge);

  it("resolves each choice", () => {
    expect(assemble(segments, pick("ours"))).toBe("fn a() {}\nlet x = 1;\nfn b() {}\n");
    expect(assemble(segments, pick("theirs"))).toBe("fn a() {}\nlet x = 2;\nfn b() {}\n");
    expect(assemble(segments, pick("both"))).toBe("fn a() {}\nlet x = 1;\nlet x = 2;\nfn b() {}\n");
    expect(assemble(segments, pick("both-reversed"))).toBe("fn a() {}\nlet x = 2;\nlet x = 1;\nfn b() {}\n");
    expect(assemble(segments, type("let x = 3;\n"))).toBe("fn a() {}\nlet x = 3;\nfn b() {}\n");
  });

  it("never glues edited text to the line after it", () => {
    expect(assemble(segments, type("let x = 3;"))).toBe("fn a() {}\nlet x = 3;\nfn b() {}\n");
    expect(assemble(segments, type(""))).toBe("fn a() {}\nfn b() {}\n");
    const windows = parseConflicts(merge.replaceAll("\n", "\r\n"));
    expect(assemble(windows, type("let x = 3;"))).toBe("fn a() {}\r\nlet x = 3;\r\nfn b() {}\r\n");
    expect(assemble(windows, type("let x = 1;\nlet y;\n", "let x = 1;\r\nlet x = 2;\r\n"))).toBe("fn a() {}\r\nlet x = 1;\r\nlet y;\r\nfn b() {}\r\n");
  });

  it("keeps markers for unresolved blocks so an unfinished result is never clean", () => {
    const result: string = assemble(segments, new Map());
    expect(result).toBe(merge);
    expect(hasConflictMarkers(result)).toBe(true);
  });

  it("round-trips diff3 with CRLF when unresolved", () => {
    expect(assemble(parseConflicts(diff3), new Map())).toBe(diff3);
  });

  it("ends the file as the chosen side ends", () => {
    // Git puts a line break before a marker, also when the file has none there.
    const text = "a\n<<<<<<< HEAD\nx = 1\n=======\nx = 2\n>>>>>>> topic\n";
    const sides = { ours: "a\nx = 1", theirs: "a\nx = 2\n" };
    const last = parseConflicts(text, sides);
    expect(assemble(last, pick("ours"), sides)).toBe("a\nx = 1");
    expect(assemble(last, pick("theirs"), sides)).toBe("a\nx = 2\n");
    expect(assemble(last, pick("both"), sides)).toBe("a\nx = 1\nx = 2\n");
    expect(assemble(last, type("x = 3"), sides)).toBe("a\nx = 3");
  });

  it("detects remaining markers", () => {
    expect(hasConflictMarkers("plain\ntext\n")).toBe(false);
  });

  it("detects markers left behind by a partial hand edit", () => {
    expect(hasConflictMarkers("<<<<<<< HEAD\nlet x = 1;\n=======\nlet x = 2;\n")).toBe(true);
    expect(hasConflictMarkers("let x = 2;\n>>>>>>> feature\n")).toBe(true);
    expect(hasConflictMarkers("Title\n=======\n")).toBe(false);
  });
});

describe("restoreLineEndings", () => {
  it("gives a CRLF file its endings back", () => {
    expect(restoreLineEndings("a\nx = 11\nb\n", "a\r\nx = 1\r\nb\r\n")).toBe("a\r\nx = 11\r\nb\r\n");
  });

  it("leaves the endings of untouched lines alone in a mixed file", () => {
    expect(restoreLineEndings("a\nnew\nb\nc\n", "a\nb\r\nc\n")).toBe("a\nnew\nb\r\nc\n");
    expect(restoreLineEndings("a\nb\nc", "a\rb\nc")).toBe("a\rb\nc");
  });

  it("follows the edit at the end of the file", () => {
    expect(restoreLineEndings("a\nb", "a\r\nb\r\n")).toBe("a\r\nb");
    expect(restoreLineEndings("a\nb\n", "a\r\nb")).toBe("a\r\nb\r\n");
    expect(restoreLineEndings("", "a\r\n")).toBe("");
  });

  it("can take the usual ending from the file around a block", () => {
    expect(restoreLineEndings("one\ntwo", "", "\r\n")).toBe("one\r\ntwo");
  });

  it("knows which ending is usual", () => {
    expect(lineEnding("a\r\nb\r\nc\n")).toBe("\r\n");
    expect(lineEnding("a\nb\r\nc\n")).toBe("\n");
    expect(lineEnding("one line")).toBe("\n");
  });
});
