import test from "node:test";
import assert from "node:assert/strict";
import { compareTagNames, sortTagNames, tagNumbers } from "./tagOrder.ts";

const sorted = (names, descending) => sortTagNames(names, (name) => name, descending);

test("tag numbers are read from the name and letters are ignored", () => {
  assert.deepEqual(tagNumbers("v1.10.0"), [1n, 10n, 0n]);
  assert.deepEqual(tagNumbers("release-2.0"), [2n, 0n]);
  assert.deepEqual(tagNumbers("build_20261028"), [20261028n]);
  assert.deepEqual(tagNumbers("stable"), []);
});

test("tags are ordered by their numbers, not by their prefix", () => {
  assert.deepEqual(sorted(["v1.9.2", "release-2.0", "v1.10.0", "1.2", "v0.9"]), [
    "v0.9",
    "1.2",
    "v1.9.2",
    "v1.10.0",
    "release-2.0",
  ]);
  assert.deepEqual(sorted(["v1.9.2", "release-2.0", "v1.10.0", "1.2", "v0.9"], true), [
    "release-2.0",
    "v1.10.0",
    "v1.9.2",
    "1.2",
    "v0.9",
  ]);
});

test("a shorter version comes before its longer continuation", () => {
  assert.deepEqual(sorted(["v1.0.1", "v1.0", "v1"]), ["v1", "v1.0", "v1.0.1"]);
});

test("tags with the same numbers fall back to their name", () => {
  assert.deepEqual(sorted(["v2.0", "release-2.0", "2.0"]), ["2.0", "release-2.0", "v2.0"]);
  assert.equal(compareTagNames("V1.0", "v1.0"), 0);
});

test("tags without numbers stay at the end in both directions", () => {
  assert.deepEqual(sorted(["stable", "v2", "latest", "v1"]), ["v1", "v2", "latest", "stable"]);
  assert.deepEqual(sorted(["stable", "v2", "latest", "v1"], true), [
    "v2",
    "v1",
    "latest",
    "stable",
  ]);
});

test("very long numbers are compared exactly", () => {
  assert.deepEqual(sorted(["b-12345678901234567891", "a-12345678901234567890"]), [
    "a-12345678901234567890",
    "b-12345678901234567891",
  ]);
});
