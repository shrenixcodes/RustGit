import { describe, expect, it } from "vitest";
import { readingLine } from "./reading";

describe("the file that is being read", () => {
  it("is the one at the top, as long as there is more than a window below", () => {
    expect(readingLine(0, 5000, 600, 32)).toBe(32);
    expect(readingLine(4400, 5000, 600, 32)).toBe(32);
  });

  it("is the last one at the end", () => {
    expect(readingLine(5000, 5000, 600, 32)).toBe(600);
    expect(readingLine(4700, 5000, 600, 32)).toBe(316);
  });

  it("is the first one where the page begins, however short it is", () => {
    expect(readingLine(0, 100, 600, 32)).toBe(32);
    expect(readingLine(100, 100, 600, 32)).toBe(600);
    expect(readingLine(0, 0, 600, 32)).toBe(32);
  });
});
