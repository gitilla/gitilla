import { test } from "node:test";
import assert from "node:assert/strict";
import { expandHunks, parsePatch } from "./diff.ts";
import { reviewBlocks } from "./diffWords.ts";
import {
  buildDiffItems,
  buildOffsets,
  buildRulerBuckets,
  computeVirtualWindow,
  expandGapState,
  findIndexAtOffset,
  formatByteSize,
  LARGE_DIFF_LINE_THRESHOLD,
  LARGE_DIFF_LONG_LINE_THRESHOLD,
  MAX_RULER_BUCKETS,
  searchDiffItems,
  sliceGapLines,
  SPLIT_CHANGE_CHUNK_LINES,
  summarizeDiffSize,
} from "./diffVirtual.ts";
import { highlightDiff } from "./syntax.ts";
import { requestDiffHighlighting } from "./diffHighlightClient.ts";

test("summarizeDiffSize flags large line counts, long minified lines, and large byte patches", () => {
  const small = summarizeDiffSize(parsePatch("@@ -1,2 +1,2 @@\n-old\n+new\n"), 100);
  assert.deepEqual(small, {
    additions: 1,
    removals: 1,
    totalLines: 2,
    maxLineLength: 3,
    isLarge: false,
    reason: null,
  });

  const manyLines =
    "@@ -0,0 +1," +
    LARGE_DIFF_LINE_THRESHOLD +
    " @@\n" +
    "+line\n".repeat(LARGE_DIFF_LINE_THRESHOLD);
  const byLines = summarizeDiffSize(parsePatch(manyLines), 5000);
  assert.equal(byLines.isLarge, true);
  assert.equal(byLines.reason, "lines");
  assert.equal(byLines.additions, LARGE_DIFF_LINE_THRESHOLD);

  const minified = summarizeDiffSize(
    parsePatch("@@ -0,0 +1,1 @@\n+" + "a".repeat(LARGE_DIFF_LONG_LINE_THRESHOLD) + "\n"),
    2000,
  );
  assert.equal(minified.isLarge, true);
  assert.equal(minified.reason, "longLines");

  const byBytes = summarizeDiffSize(parsePatch("@@ -1 +1 @@\n-a\n+b\n"), 400_000);
  assert.equal(byBytes.isLarge, true);
  assert.equal(byBytes.reason, "bytes");
});

test("sliceGapLines collapses long unchanged spans and expands incrementally or completely", () => {
  const lines = Array.from({ length: 100 }, (_, i) => ({
    kind: "context",
    text: `line ${i + 1}`,
    oldLine: i + 1,
    newLine: i + 1,
  }));
  const collapsed = sliceGapLines(lines, undefined);
  assert.equal(collapsed.topLines.length, 0);
  assert.equal(collapsed.bottomLines.length, 0);
  assert.equal(collapsed.hiddenCount, 100);
  assert.equal(collapsed.hiddenStartNew, 1);
  assert.equal(collapsed.hiddenEndNew, 100);

  let state = expandGapState({}, "g1", "down", 20);
  state = expandGapState(state, "g1", "up", 15);
  const partial = sliceGapLines(lines, state.g1);
  assert.equal(partial.topLines.length, 20);
  assert.equal(partial.bottomLines.length, 15);
  assert.equal(partial.hiddenCount, 65);
  assert.equal(partial.hiddenStartNew, 21);
  assert.equal(partial.hiddenEndNew, 85);

  const allState = expandGapState(state, "g1", "all");
  const full = sliceGapLines(lines, allState.g1);
  assert.equal(full.hiddenCount, 0);
  assert.equal(full.topLines.length, 100);
});

test("buildDiffItems collapses unchanged gaps in unified mode and chunks huge split change blocks", () => {
  const fileLines = Array.from({ length: 200 }, (_, i) => `row ${i + 1}`);
  const patch = "@@ -50,1 +50,1 @@\n-old 50\n+row 50\n@@ -150,1 +150,1 @@\n-old 150\n+row 150\n";
  const hunks = parsePatch(patch);
  const expanded = expandHunks(hunks, fileLines.join("\n") + "\n");
  assert.ok(expanded);

  const inlineLayout = buildDiffItems({
    shownHunks: expanded,
    groups: [],
    mode: "inline",
    connected: false,
    gapExpansions: {},
  });
  const gaps = inlineLayout.items.filter((item) => item.kind === "gap");
  assert.equal(gaps.length, 3);
  assert.equal(gaps[0].hiddenCount, 49);
  assert.equal(gaps[1].hiddenCount, 99);
  assert.equal(gaps[2].hiddenCount, 50);
  assert.ok(
    inlineLayout.items.length < 20,
    "collapsed unified layout should stay compact instead of mounting 200 rows",
  );

  // Huge single split change block (e.g. brand-new 450-line file) gets chunked for virtualization.
  const hugeNewPatch =
    "@@ -0,0 +1,450 @@\n" +
    Array.from({ length: 450 }, (_, i) => `+added ${i + 1}`).join("\n") +
    "\n";
  const hugeHunks = parsePatch(hugeNewPatch).map((h) => ({ ...h, before: [], after: [] }));
  const groups = reviewBlocks(hugeHunks);
  const splitLayout = buildDiffItems({
    shownHunks: hugeHunks,
    groups,
    mode: "split",
    connected: false,
    gapExpansions: {},
  });
  const changeChunks = splitLayout.items.filter((item) => item.kind === "split-change");
  assert.equal(changeChunks.length, Math.ceil(450 / SPLIT_CHANGE_CHUNK_LINES));
  assert.equal(changeChunks[0].isFirstChunk, true);
  assert.equal(changeChunks[1].isFirstChunk, false);
  assert.equal(splitLayout.changeItemIndices[0], 1);
});

test("virtual window and prefix-sum offsets locate rows in O(log N) and respect measured heights", () => {
  const patch =
    "@@ -0,0 +1,1000 @@\n" +
    Array.from({ length: 1000 }, (_, i) => `+line ${i + 1}`).join("\n") +
    "\n";
  const hunks = parsePatch(patch).map((h) => ({ ...h, before: [], after: [] }));
  const layout = buildDiffItems({
    shownHunks: hunks,
    groups: [],
    mode: "hunk",
    connected: false,
    gapExpansions: {},
  });
  const measured = new Map([[layout.items[5].id, 72]]);
  const offsets = buildOffsets(layout.items, measured);
  assert.equal(offsets.length, layout.items.length + 1);
  assert.equal(offsets[6] - offsets[5], 72);

  const indexAtMid = findIndexAtOffset(offsets, 12_000);
  assert.ok(offsets[indexAtMid] <= 12_000 && offsets[indexAtMid + 1] > 12_000);

  const win = computeVirtualWindow(offsets, 12_000, 600, 240);
  assert.ok(win.end - win.start < 60, "virtual window mounts only visible slice + overscan");
  assert.ok(win.paddingTop > 0 && win.paddingBottom > 0);
  assert.equal(
    Math.round(win.paddingTop + (offsets[win.end] - offsets[win.start]) + win.paddingBottom),
    Math.round(win.totalHeight),
  );
});

test("buildRulerBuckets caps marker count for large diffs with hundreds of changes", () => {
  const lines = [];
  for (let i = 0; i < 300; i++) lines.push(` ctx ${i}`, `-old ${i}`, `+new ${i}`);
  const patch = `@@ -1,600 +1,600 @@\n${lines.join("\n")}\n`;
  const hunks = parsePatch(patch).map((h) => ({ ...h, before: [], after: [] }));
  const groups = reviewBlocks(hunks);
  const changes = groups.flat().filter((b) => b.kind === "change");
  assert.equal(changes.length, 300);

  const layout = buildDiffItems({
    shownHunks: hunks,
    groups,
    mode: "split",
    connected: false,
    gapExpansions: {},
  });
  const offsets = buildOffsets(layout.items, new Map());
  const buckets = buildRulerBuckets(changes, layout.changeItemIndices, offsets);
  assert.ok(buckets.length <= MAX_RULER_BUCKETS);
  assert.equal(
    buckets.reduce((sum, b) => sum + b.count, 0),
    300,
  );
});

test("searchDiffItems finds matches across off-screen virtualized rows in both inline and split modes", () => {
  const patch = "@@ -1,3 +1,3 @@\n context alpha\n-old needle here\n+new needle and needle\n";
  const hunks = parsePatch(patch).map((h) => ({ ...h, before: [], after: [] }));
  const hunkLayout = buildDiffItems({
    shownHunks: hunks,
    groups: [],
    mode: "hunk",
    connected: false,
    gapExpansions: {},
  });
  const hunkMatches = searchDiffItems(hunkLayout.items, "needle");
  assert.equal(hunkMatches.length, 3);
  assert.equal(hunkMatches[0].start, 4);

  const groups = reviewBlocks(hunks);
  const splitLayout = buildDiffItems({
    shownHunks: hunks,
    groups,
    mode: "split",
    connected: false,
    gapExpansions: {},
  });
  const splitMatches = searchDiffItems(splitLayout.items, "needle");
  assert.equal(splitMatches.length, 3);
  assert.match(splitMatches[0].cellId, /:old:0$/);
  assert.match(splitMatches[1].cellId, /:new:0$/);
});

test("chunked syntax highlighting and async highlight fallback handle large diffs safely", async () => {
  const bigLines = Array.from(
    { length: 1200 },
    (_, i) => `+const value_${i} = ${i} + "${"x".repeat(80)}";`,
  ).join("\n");
  const hunks = parsePatch(`@@ -0,0 +1,1200 @@\n${bigLines}\n`);
  // Default (non-chunked) skips > 100k chars; chunkLarge highlights in safe slices.
  assert.equal(highlightDiff(hunks, "big.ts").new.size, 0);
  const chunked = highlightDiff(hunks, "big.ts", null, { chunkLarge: true });
  assert.equal(chunked.new.size, 1200);
  assert.match(chunked.new.get(1), /hljs-keyword/);

  const asyncResult = await requestDiffHighlighting({
    hunks,
    path: "big.ts",
    enableSyntax: true,
    enableWordDiff: false,
    groups: [],
  });
  assert.equal(asyncResult.new.size, 1200);
  assert.equal(formatByteSize(1536), "2 KiB");
  assert.equal(formatByteSize(2 * 1024 * 1024), "2.00 MiB");
});
