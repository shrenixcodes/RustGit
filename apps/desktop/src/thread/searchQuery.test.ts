import { describe, expect, it } from "vitest";
import { parseThreadSearch } from "./searchQuery";

const localDay = (year: number, month: number, day: number): number => Math.floor(new Date(year, month - 1, day).getTime() / 1000);

describe("parseThreadSearch", () => {
  it("looks for every word in the message", () => {
    expect(parseThreadSearch("  fix  login ")).toEqual({ revision: null, search: { words: ["fix", "login"], author: null }, since: null, until: null });
    expect(parseThreadSearch("").search).toBeNull();
  });

  it("keeps words in quotation marks together", () => {
    expect(parseThreadSearch('login "dark mode" fix').search?.words).toEqual(["login", "dark mode", "fix"]);
    expect(parseThreadSearch('author:"Ada Lovelace"').search).toEqual({ words: [], author: "Ada Lovelace" });
    // While the closing mark is still to be typed, the words count one by one.
    expect(parseThreadSearch('"dark mode').search?.words).toEqual(["dark", "mode"]);
  });

  it("filters by author, dates and branch, together with words", () => {
    expect(parseThreadSearch("author:ada since:2026-01-31 fix until:2026-02-28 branch:feature/x")).toEqual({
      revision: "feature/x",
      search: { words: ["fix"], author: "ada" },
      since: localDay(2026, 1, 31),
      until: localDay(2026, 2, 28) + 24 * 3600 - 1,
    });
  });

  it("treats unusable qualifiers as words", () => {
    const parsed = parseThreadSearch("since:2026-02-30 branch:--all");
    expect(parsed.since).toBeNull();
    expect(parsed.revision).toBeNull();
    expect(parsed.search?.words).toEqual(["since:2026-02-30", "branch:--all"]);
  });

  it("applies date filters alone without a text search", () => {
    const parsed = parseThreadSearch("since:2026-01-01");
    expect(parsed.search).toBeNull();
    expect(parsed.since).toBe(localDay(2026, 1, 1));
  });
});
