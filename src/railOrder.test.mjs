import { test } from "node:test";
import assert from "node:assert/strict";
import { readRailOrder, moveRailItem, railItems } from "./railOrder.ts";

test("uses the default order without a valid saved one", () => {
  assert.deepEqual(readRailOrder(null), [...railItems]);
  assert.deepEqual(readRailOrder("{oops"), [...railItems]);
  assert.deepEqual(readRailOrder('{"a":1}'), [...railItems]);
});

test("keeps the saved order, drops unknown and duplicate entries, and places missing ones after their default neighbour", () => {
  assert.deepEqual(readRailOrder('["terminal","commit","nope","terminal","repository"]'), [
    "terminal",
    "commit",
    "issues",
    "pull-requests",
    "pipelines",
    "workflows",
    "repository",
    "group",
  ]);
  assert.deepEqual(readRailOrder('["pipelines"]'), [
    "repository",
    "group",
    "commit",
    "issues",
    "pull-requests",
    "pipelines",
    "workflows",
    "terminal",
  ]);
});

test("moves an item before or after a target", () => {
  assert.deepEqual(moveRailItem(railItems, "terminal", "repository", false), [
    "terminal",
    "repository",
    "group",
    "commit",
    "issues",
    "pull-requests",
    "pipelines",
    "workflows",
  ]);
  assert.deepEqual(moveRailItem(railItems, "repository", "commit", true), [
    "group",
    "commit",
    "repository",
    "issues",
    "pull-requests",
    "pipelines",
    "workflows",
    "terminal",
  ]);
  assert.deepEqual(moveRailItem(railItems, "group", "group", true), [...railItems]);
});
