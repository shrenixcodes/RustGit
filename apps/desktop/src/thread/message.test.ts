import { describe, expect, it } from "vitest";
import { headlineLength, linesOfText, reflow } from "./message";

describe("the text of a commit message", () => {
  it("lets a paragraph flow that was only broken because its lines were full", () => {
    const written = "Support can now see every attempt to settle a payment, not only the\nlast one. Card numbers stay redacted in all of them, as they are in the\naudit log.";
    expect(reflow(written)).toBe("Support can now see every attempt to settle a payment, not only the last one. Card numbers stay redacted in all of them, as they are in the audit log.");
  });

  it("keeps what was broken on purpose", () => {
    const written = "Short line.\nAnother one.\n\nA new paragraph.";
    expect(reflow(written)).toBe(written);
  });

  it("keeps every item of a list, and joins the lines of each", () => {
    const written = "- The first item is long enough that it has to go on in the next\n  line, which is set in a little\n- The second item\n10. The tenth";
    expect(reflow(written)).toBe("- The first item is long enough that it has to go on in the next line, which is set in a little\n- The second item\n10. The tenth");
  });

  it("does not touch code, quotes and the lines that tools read", () => {
    const written = [
      "This paragraph ends with a line that is as long as a line can be here",
      "Signed-off-by: Ada Lovelace <ada@example.invalid>",
      "Co-authored-by: Charles Babbage <charles.babbage@example.invalid>",
      "Fixes: 1234567 (\"A summary that is long enough to fill the line\")",
      "Cc: somebody@example.invalid",
      "```",
      "const everything = [\"in here\", \"stays\", \"exactly\", \"as\", \"it was written\"];",
      "more();",
      "```",
      "    indented code that is long enough to be mistaken for a paragraph",
      "    more of it",
      "> a quote that is long enough to be mistaken for a paragraph, too",
      "> more of it",
    ].join("\n");
    expect(reflow(written)).toBe(written);
  });

  it("knows how much room a text and a headline need", () => {
    expect(linesOfText("")).toBe(1);
    expect(linesOfText("one\n\ntwo")).toBe(3);
    expect(linesOfText("x".repeat(120))).toBe(3);
    expect(headlineLength("Fix main")).toBeUndefined();
    expect(headlineLength("x".repeat(60))).toBe("long");
    expect(headlineLength("x".repeat(120))).toBe("longer");
  });
});
