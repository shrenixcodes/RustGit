import { describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import type { HeadState, LogCommit, RefEntry } from "../services/types";
import { commitNode, LOOSE_END, mapNode } from "../stores/workspace";
import { useThreadModel, type ThreadModel } from "./threadModel";

const OID = (name: string): string => name.padEnd(40, "0");
const commit = (name: string, ...parents: string[]): LogCommit => ({ oid: OID(name), parents: parents.map(OID), summary: name, authorName: "Ada", authorEmail: "a@x", authorTime: 1, committerTime: 1 });
const branch = (shortName: string, at: string): RefEntry => ({ fullName: `refs/heads/${shortName}`, shortName, kind: "local", oid: OID(at), upstream: null, ahead: null, behind: null, upstreamGone: false, lastCommitTime: 1, lastCommitSummary: "" });
const head: HeadState = { kind: "branch", name: "main" };
// A row of four, of which only the first and the last mean anything on the map.
const commits: LogCommit[] = [commit("a4", "a3"), commit("a3", "a2"), commit("a2", "a1"), commit("a1")];

function model({ map = false, searching = false }: { map?: boolean; searching?: boolean }): ThreadModel {
  const pages = [{ commits, hasMore: false }];
  return renderHook(() => useThreadModel({ pages, refs: [branch("main", "a4")], head, headOid: OID("a4"), map, searching })).result.current;
}

describe("the rows of the thread", () => {
  it("begin with the next commit, except among what a search found", () => {
    const thread: ThreadModel = model({});
    expect(thread.rows.map((row) => row.id)).toEqual([LOOSE_END, ...["a4", "a3", "a2", "a1"].map((name) => commitNode(OID(name)))]);
    expect(thread.headIndex).toBe(1);
    const found: ThreadModel = model({ searching: true });
    expect(found.rows[0]).toMatchObject({ kind: "commit", graph: undefined });
    expect(found.rows).toHaveLength(4);
  });

  it("leave out plain commits on the map, and say how many", () => {
    const map: ThreadModel = model({ map: true });
    expect(map.rows.map((row) => row.id)).toEqual([LOOSE_END, mapNode(OID("a4")), mapNode(OID("a1"))]);
    expect(map.rows[1]).toMatchObject({ hidden: 2 });
    expect(map.loaded).toBe(4);
  });

  it("find the same commit in the other view, or the next one below that stands for it", () => {
    const map: ThreadModel = model({ map: true });
    expect(map.counterpartOf(commitNode(OID("a4")))).toBe(mapNode(OID("a4")));
    expect(map.counterpartOf(commitNode(OID("a3")))).toBe(mapNode(OID("a1")));
    const thread: ThreadModel = model({});
    expect(thread.counterpartOf(mapNode(OID("a1")))).toBe(commitNode(OID("a1")));
    // Nothing to do for what is there already, for the next commit, and for what is not loaded.
    expect(thread.counterpartOf(commitNode(OID("a1")))).toBeNull();
    expect(thread.counterpartOf(LOOSE_END)).toBeNull();
    expect(thread.counterpartOf(mapNode(OID("ff")))).toBeNull();
  });
});
