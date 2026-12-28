import { describe, expect, it } from "vitest";
import { wrappedRows } from "./wrap";

describe("wrappedRows", () => {
  it("is one row for what fits", () => {
    expect(wrappedRows("", 10)).toBe(1);
    expect(wrappedRows("0123456789", 10)).toBe(1);
    expect(wrappedRows("x".repeat(5000), Infinity)).toBe(1);
  });

  it("breaks after spaces, and long words anywhere", () => {
    // "aaaa bbbb" is nine wide; "cccc" goes to the next row as a whole.
    expect(wrappedRows("aaaa bbbb cccc", 10)).toBe(2);
    expect(wrappedRows("x".repeat(25), 10)).toBe(3);
    expect(wrappedRows(`ab ${"x".repeat(9)}`, 10)).toBe(2);
    // A word longer than a row starts where it is and is cut.
    expect(wrappedRows(`ab ${"x".repeat(20)}`, 10)).toBe(3);
  });

  it("lets spaces at the end of a row hang over it", () => {
    expect(wrappedRows("0123456789   ", 10)).toBe(1);
    expect(wrappedRows("0123456789   x", 10)).toBe(2);
  });

  it("counts a tab up to the next multiple of four", () => {
    expect(wrappedRows("\t\t12", 10)).toBe(1);
    expect(wrappedRows("\t\t123", 10)).toBe(2);
    expect(wrappedRows("ab\t123456", 10)).toBe(1);
  });
});
