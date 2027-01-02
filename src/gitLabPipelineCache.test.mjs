import assert from "node:assert/strict";
import test from "node:test";
import { setBoundedDetails, setBoundedLogs, touchLru } from "./gitLabPipelineCache.ts";

test("reading a finished pipeline protects it from the next eviction", () => {
  const cache = new Map();
  for (let id = 1; id <= 25; id++) setBoundedDetails(cache, String(id), { id });
  const first = cache.get("1");
  assert.equal(touchLru(cache, "1"), first);
  assert.equal(touchLru(cache, "missing"), undefined);
  setBoundedDetails(cache, "26", { id: 26 });
  assert.equal(cache.size, 25);
  assert.equal(cache.get("1"), first);
  assert.equal(cache.has("2"), false);
});

test("finished logs keep the six most recently written or read jobs", () => {
  const cache = new Map();
  for (let id = 1; id <= 6; id++) setBoundedLogs(cache, String(id), { text: "log" });
  setBoundedLogs(cache, "1", { text: "updated" });
  touchLru(cache, "2");
  setBoundedLogs(cache, "7", { text: "new" });
  assert.deepEqual([...cache.keys()], ["4", "5", "6", "1", "2", "7"]);
  assert.equal(cache.get("1").text, "updated");
});

test("the log budget evicts older jobs and rejects oversized replacements", () => {
  const cache = new Map();
  const limit = 4 * 1024 * 1024;
  setBoundedLogs(cache, "a", { text: "a" });
  setBoundedLogs(cache, "b", { text: "b" });
  setBoundedLogs(cache, "c", { text: "c".repeat(limit) });
  assert.deepEqual([...cache.keys()], ["c"]);
  setBoundedLogs(cache, "c", { text: "c".repeat(limit + 1) });
  assert.equal(cache.size, 0);
});
