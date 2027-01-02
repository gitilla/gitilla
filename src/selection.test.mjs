import { test } from "node:test";
import assert from "node:assert/strict";
import { selectFiles, reconcileSelection } from "./worktree.ts";
import { nextItemIndex } from "./keyboard.ts";
const pick = (path, group = "unstaged") => ({ path, group });
const order = ["a", "b", "c", "d"];

test("plain selection replaces, modifier toggles, switching groups resets", () => {
  let value = selectFiles(null, pick("a"), order, false, false);
  value = selectFiles(value, pick("c"), order, true, false);
  assert.deepEqual(value.paths, ["a", "c"]);
  value = selectFiles(value, pick("c"), order, true, false);
  assert.deepEqual(value.paths, ["a"]);
  assert.equal(value.path, "a");
  assert.equal(selectFiles(value, pick("a"), order, true, false), null);
  assert.deepEqual(selectFiles(value, pick("b", "staged"), order, true, false).paths, ["b"]);
});

test("shift selects visible sorted range and preserves anchor in either direction", () => {
  const start = selectFiles(null, pick("c"), order, false, false);
  const range = selectFiles(start, pick("a"), order, false, true);
  assert.deepEqual(range.paths, ["a", "b", "c"]);
  assert.equal(range.anchor, "c");
  assert.deepEqual(selectFiles(range, pick("b"), order, false, true).paths, ["b", "c"]);
  assert.deepEqual(selectFiles(start, pick("d"), ["d", "c", "b", "a"], false, true).paths, [
    "d",
    "c",
  ]);
});

test("refresh prunes missing paths and completed actions can follow files to the other list", () => {
  const selection = { ...pick("b"), paths: ["a", "b"], anchor: "a" };
  const changes = {
    bare: false,
    unstaged: [{ path: "a" }],
    staged: [{ path: "b" }],
    conflicts: [],
  };
  const pruned = reconcileSelection(selection, changes);
  assert.deepEqual(pruned.paths, ["a"]);
  assert.equal(pruned.path, "a");
  assert.equal(reconcileSelection(pick("b"), changes), null);
  assert.equal(reconcileSelection(pick("b"), changes, true).group, "staged");
  assert.equal(reconcileSelection(pick("missing"), changes, true), null);
  assert.equal(reconcileSelection(null, changes), null);
});

test("keyboard navigation starts at the first row and stops at list boundaries", () => {
  assert.equal(nextItemIndex(-1, 3, false), 0);
  assert.equal(nextItemIndex(-1, 3, true), 0);
  assert.equal(nextItemIndex(2, 3, false), 2);
  assert.equal(nextItemIndex(0, 3, true), 0);
  assert.equal(nextItemIndex(0, 1, true), 0);
  assert.equal(nextItemIndex(1, 3, true), 0);
  assert.equal(nextItemIndex(1, 3, false), 2);
  assert.equal(nextItemIndex(-1, 0, false), -1);
});

test("graph navigation traverses the working directory and commits without wrapping", () => {
  const nodes = ["work-in-progress", "first-commit", "last-commit"];
  assert.equal(
    nodes[nextItemIndex(nodes.indexOf("first-commit"), nodes.length, true)],
    "work-in-progress",
  );
  assert.equal(nodes[nextItemIndex(0, nodes.length, true)], "work-in-progress");
  assert.equal(nodes[nextItemIndex(0, nodes.length, false)], "first-commit");
  assert.equal(nodes[nextItemIndex(2, nodes.length, false)], "last-commit");
  assert.equal(nextItemIndex(0, 1, true), 0);
  assert.equal(nextItemIndex(0, 1, false), 0);
});
