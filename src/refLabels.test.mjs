import test from "node:test";
import assert from "node:assert/strict";
import {
  splitRefName,
  fittingRefs,
  refBadgeWidth,
  refsFitWidth,
  aheadBehind,
  syncText,
} from "./refLabels.ts";

test("long ref names are cut in the middle and keep their last words", () => {
  assert.deepEqual(splitRefName("main"), ["main", ""]);
  assert.deepEqual(splitRefName("feature/column"), ["feature/column", ""]);
  assert.deepEqual(splitRefName("feat/stash-menu-style"), ["feat/stash-", "menu-style"]);
  assert.deepEqual(splitRefName("origin/feat/merge-tool"), ["origin/feat/", "merge-tool"]);
  assert.deepEqual(splitRefName("releaseverylongname2026"), ["releaseverylongna", "me2026"]);
});

test("labels that do not fit move behind the overflow chip, the first one always stays", () => {
  const widths = ["main", "feat/app-zoom", "v1.0"].map((name) => refBadgeWidth(name));
  assert.equal(fittingRefs(widths, 1000), 3);
  assert.equal(fittingRefs(widths, 190), 2);
  assert.equal(fittingRefs(widths, 60), 1);
  assert.equal(fittingRefs([], 100), 0);
  // The last visible label may shrink, so a long second name does not hide itself behind "+1" when most of it fits.
  const long = [refBadgeWidth("main"), refBadgeWidth("feat/a-very-long-branch-name")];
  assert.equal(fittingRefs(long, long[0] + 4 + 100), 2);
});

test("a long label leaves room for a short branch on the same commit in either checkout order", () => {
  const long = refBadgeWidth("A-feature-with-a-very-long-name", { state: "unpublished" });
  const short = refBadgeWidth("B", { state: "synced", remote: "origin/B" });
  for (const widths of [
    [long, short],
    [short, long],
  ]) {
    assert.equal(fittingRefs(widths, 194), 2);
    assert.equal(fittingRefs(widths, 114), 1);
  }
});

test("auto-fit width covers the busiest row", () => {
  const row = [
    refBadgeWidth("main", { state: "synced", remote: "origin/main" }),
    refBadgeWidth("feat/stash-menu-style"),
  ];
  assert.equal(refsFitWidth([[refBadgeWidth("v1")], row]), Math.ceil(row[0] + row[1] + 4) + 8);
  assert.equal(refsFitWidth([]), 8);
});

test("sync state widens the label by its glyph or its counts", () => {
  const plain = refBadgeWidth("main");
  assert.equal(refBadgeWidth("main", { state: "synced", remote: "origin/main" }), plain + 17);
  assert.equal(refBadgeWidth("main", { state: "unpublished" }), plain + 16);
  const diverged = { state: "diverged", remote: "origin/main", ahead: 2, behind: 13 };
  assert.equal(syncText(diverged), "↑2 ↓13");
  assert.equal(refBadgeWidth("main", diverged), plain + 5 + 6 * 6.6);
  assert.equal(syncText({ ...diverged, behind: 0 }), "↑2");
});

test("ahead and behind count the commits only one tip reaches", () => {
  const commits = [
    { id: "l2", parents: ["l1"] },
    { id: "l1", parents: ["base"] },
    { id: "r1", parents: ["base"] },
    { id: "base", parents: ["root"] },
    { id: "root", parents: [] },
  ];
  assert.deepEqual(aheadBehind(commits, "l2", "r1"), [2, 1]);
  assert.deepEqual(aheadBehind(commits, "l2", "base"), [2, 0]);
  assert.deepEqual(aheadBehind(commits, "base", "l2"), [0, 2]);
  assert.equal(aheadBehind(commits, "l2", "missing"), null);
});
