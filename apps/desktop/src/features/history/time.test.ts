import { describe, expect, it } from "vitest";
import { formatAbsolute, formatRelative, isoTime } from "./time";

/** Half past three in the afternoon, local time. */
const now: Date = new Date(2026, 11, 27, 15, 30);
const ago = (seconds: number): string => formatRelative(now.getTime() / 1000 - seconds, now.getTime());

describe("formatRelative", () => {
  it.each([
    [5, "just now"],
    [-30, "just now"],
    [60, "1 min ago"],
    [59 * 60 + 59, "59 min ago"],
    [3600, "1 h ago"],
    [15 * 3600, "15 h ago"],
  ])("%s seconds ago is %s", (seconds, text) => {
    expect(ago(seconds)).toBe(text);
  });

  it("names yesterday, and keeps counting hours shortly after midnight", () => {
    expect(ago(16 * 3600)).toMatch(/^Yesterday, 11:30/);
    const night: Date = new Date(2026, 11, 27, 0, 30);
    expect(formatRelative(night.getTime() / 1000 - 3600, night.getTime())).toBe("1 h ago");
  });

  it("gives the day for older commits, and the year when it is another one", () => {
    expect(ago(3 * 24 * 3600)).toMatch(/24/);
    expect(ago(3 * 24 * 3600)).not.toMatch(/2026/);
    expect(ago(400 * 24 * 3600)).toMatch(/2025/);
  });

  it("does not call a date in the future recent", () => {
    expect(ago(-2 * 3600)).toMatch(/27/);
  });
});

describe("dates that Git accepts and JavaScript does not", () => {
  it.each([99_999_999_999_999, -99_999_999_999_999, Number.NaN])("%s never throws", (seconds) => {
    expect(formatRelative(seconds)).toBe("unknown date");
    expect(formatAbsolute(seconds)).toContain("unknown date");
    expect(isoTime(seconds)).toBeUndefined();
  });

  it("gives a machine-readable time otherwise", () => {
    expect(isoTime(0)).toBe("1970-01-01T00:00:00.000Z");
  });
});
