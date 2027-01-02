// From apps/desktop, run node --expose-gc tests/benchmarks/memory.mjs
// Measures live JS heap above each fixture's baseline. No Git or WebView is started.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { MutationObserver } from "@tanstack/react-query";
import { runnerImport } from "vite";

if (!global.gc) throw new Error("Run Node with --expose-gc");

const { module: { HistoryLayoutCache } } = await runnerImport("./src/features/history/historyLayout.ts", { configFile: false });
const { module: { createQueryClient, queryKeys } } = await runnerImport("./src/services/queryClient.ts", { configFile: false });

function heap() {
  global.gc();
  return process.memoryUsage().heapUsed;
}

function report(name, baseline) {
  console.log(`${name}: ${((heap() - baseline) / 2 ** 20).toFixed(2)} MiB`);
}

function history() {
  const pages = Array.from({ length: 100 }, (_, page) => ({
    hasMore: page < 99,
    commits: Array.from({ length: 300 }, (_, row) => {
      const index = page * 300 + row;
      return { oid: String(index), parents: index === 29_999 ? [] : [String(index + 1)] };
    }),
  }));
  const cache = new HistoryLayoutCache();
  const baseline = heap();
  const result = cache.update(pages, "0", true);
  report("Graph layout for 30,000 commits across 100 pages", baseline);
  assert.equal(result.rows.length, 30_000);
  assert.equal(cache.update(pages, "0", true).rows[0], result.rows[0]);
}

function status(batch) {
  return {
    branch: { head: "main", oid: "abc", upstream: null, ahead: 0, behind: 0 },
    inProgress: "none",
    files: Array.from({ length: 5000 }, (_, i) => ({
      path: `src/${batch}/file-${i}.ts`, originalPath: null, staged: null, unstaged: "modified", conflicted: false,
    })),
  };
}

function pathChurn() {
  const client = createQueryClient();
  const key = queryKeys.status(1);
  const empty = { ...status(0), files: [] };
  client.setQueryData(key, empty);
  const baseline = heap();
  for (let i = 0; i < 20; i++) client.setQueryData(key, status(i));
  client.setQueryData(key, empty);
  report("Status after 100,000 temporary paths disappear", baseline);
  assert.equal(client.getQueryData(key).files.length, 0);
  client.clear();
}

async function staging() {
  const client = createQueryClient();
  const key = queryKeys.status(1);
  const observer = new MutationObserver(client, {
    // Node would otherwise default to infinite retention instead of the browser's five minutes.
    gcTime: client.getDefaultOptions().mutations.gcTime ?? 300_000,
    mutationFn: async (i) => {
      const snapshot = status(0);
      snapshot.files[i].staged = "modified";
      return snapshot;
    },
    onSuccess: (snapshot) => client.setQueryData(key, snapshot),
  });
  const stop = observer.subscribe(() => {});
  const baseline = heap();
  for (let i = 0; i < 40; i++) await observer.mutate(i);
  await delay(11_000);
  report("40 successive staging results with 5,000 files each, after 11 seconds", baseline);
  assert.equal(client.getQueryData(key).files[39].staged, "modified");
  assert.equal(observer.getCurrentResult().status, "success");
  stop();
  for (const mutation of client.getMutationCache().getAll()) mutation.destroy();
  client.clear();
}

history();
pathChurn();
await staging();
