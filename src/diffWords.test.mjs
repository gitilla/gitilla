import test from "node:test";
import assert from "node:assert/strict";
import { parsePatch } from "./diff.ts";
import { reviewBlocks, highlightEdits, ribbonGeometry } from "./diffWords.ts";

function compare(patch, syntax = { old: new Map(), new: new Map() }) {
  return highlightEdits(reviewBlocks(parsePatch("@@ -1,2 +1,2 @@\n" + patch)), syntax);
}

test("split navigation counts separate edits even in the same hunk", () => {
  const groups = reviewBlocks(
    parsePatch("@@ -1,2 +1,2 @@\n-old\n+new\n same\n+extra\n@@ -14 +15 @@\n-removed"),
  );
  assert.deepEqual(
    groups.map((group) => group.map((b) => b.index)),
    [[0, -1, 1], [2]],
  );
});

test("highlights changed names and decimal values after an insertion", () => {
  const { old, new: next } = compare(
    "-return floor(value * 0.20);\n+check();\n+return round(value * 0.22);",
  );
  assert.equal(
    old.get(1),
    'return <mark class="diff-word">floor</mark>(value * <mark class="diff-word">0.20</mark>);',
  );
  assert.equal(
    next.get(2),
    'return <mark class="diff-word">round</mark>(value * <mark class="diff-word">0.22</mark>);',
  );
  assert.equal(next.has(1), false);
});

test("markup preserves highlighting, escaping and non-BMP characters", () => {
  const syntax = { old: new Map([[1, "<span>😀 &lt; one</span>"]]), new: new Map() };
  const result = compare("-😀 < one\n+😀 < two", syntax);
  assert.equal(result.old.get(1), '<span>😀 &lt; <mark class="diff-word">one</mark></span>');
  assert.equal(result.new.get(1), '😀 &lt; <mark class="diff-word">two</mark>');
  assert.equal(syntax.old.get(1), "<span>😀 &lt; one</span>");
});

test("skips unrelated lines, whitespace and very long lines", () => {
  for (const patch of [
    "-hello\n+world",
    "-const name\n+const  name",
    "-call(" + "x".repeat(1100) + ")\n+call(y)",
  ]) {
    const result = compare(patch);
    assert.deepEqual([result.old.size, result.new.size], [0, 0]);
  }
});

test("ribbonGeometry builds closed bezier ribbons strictly inside the central gutter", () => {
  const { fill, edges } = ribbonGeometry(32, 39.25, 40.75, 40, 80);
  assert.match(
    fill,
    /^M0 39\.25C14\.4 39\.25 17\.6 40 32 40L32 80C17\.6 80 14\.4 40\.75 0 40\.75Z$/,
  );
  assert.equal(edges, "M0 39.25C14.4 39.25 17.6 40 32 40M0 40.75C14.4 40.75 17.6 80 32 80");
});
