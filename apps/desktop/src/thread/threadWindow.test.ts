import { describe, expect, it } from "vitest";
import { computeThreadWindow, rowTop } from "./threadWindow";

describe("rows of the history", () => {
  it("renders only what is near the viewport", () => {
    expect(computeThreadWindow(10_000, 30, 30 * 1000, 600, 5)).toEqual({ start: 995, end: 1026 });
    expect(computeThreadWindow(10_000, 30, 0, 600, 5)).toEqual({ start: 0, end: 26 });
    expect(computeThreadWindow(12, 30, 0, 600, 5)).toEqual({ start: 0, end: 12 });
  });

  it("leaves room for the taller first row", () => {
    expect(rowTop(0, 30, 24)).toBe(0);
    expect(rowTop(3, 30, 24)).toBe(90 + 24);
    // The last pixel of the first row still belongs to it, the next one does not.
    expect(computeThreadWindow(100, 30, 53, 10, 0, 24).start).toBe(0);
    expect(computeThreadWindow(100, 30, 54, 10, 0, 24).start).toBe(1);
  });

  it("has nothing to render without rows", () => {
    expect(computeThreadWindow(0, 30, 0, 600, 5)).toEqual({ start: 0, end: 0 });
  });
});
