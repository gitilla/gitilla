import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePatch, splitRows, nextHunkIndex, hunkAtScroll, diffScrollPosition } from './diff.ts';

test('parses multiple hunks, ranges, literal signs and missing final newline', () => {
  const patch = 'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -2,2 +2,3 @@ fn\n keep\n--old\n++new\n+è nuovo\n\\ No newline at end of file\n@@ -10 +11 @@\n-x\n+y\n';
  const hunks = parsePatch(patch);
  assert.equal(hunks.length, 2);
  assert.deepEqual(hunks[0].lines.map(({kind, text, oldLine, newLine}) => [kind, text, oldLine, newLine]), [
    ['context','keep',2,2], ['removed','-old',3,null], ['added','+new',null,3], ['added','è nuovo',null,4], ['note','\\ No newline at end of file',null,null],
  ]);
  assert.equal(hunks[1].lines[1].newLine, 11);
});

test('split aligns replacement blocks and pads asymmetric insertions/deletions', () => {
  const [hunk] = parsePatch('@@ -1,4 +1,4 @@\n same\n-old1\n-old2\n+new1\n tail\n+extra\n');
  const rows = splitRows(hunk.lines);
  assert.deepEqual(rows.map(row=>[row.left?.text ?? null,row.right?.text ?? null]), [['same','same'],['old1','new1'],['old2',null],['tail','tail'],[null,'extra']]);
});

test('zero ranges, empty diffs and metadata do not invent source lines', () => {
  assert.deepEqual(parsePatch('diff --git a/x b/y\nsimilarity index 100%\nrename from x\nrename to y\n'), []);
  const [added] = parsePatch('@@ -0,0 +1 @@\n+new\n');
  assert.equal(added.lines[0].oldLine, null);
  assert.equal(added.lines[0].newLine, 1);
  const [removed] = parsePatch('@@ -1 +0,0 @@\n-old\n');
  assert.equal(splitRows(removed.lines)[0].right, null);
});

test('no-newline markers stay with the corresponding side without mutating parsed lines', () => {
  const [hunk] = parsePatch('@@ -1 +1 @@\n-old\n\\ No newline at end of file\n+new\n\\ No newline at end of file\n');
  const rows = splitRows(hunk.lines);
  assert.equal(rows[0].left.noNewline, true);
  assert.equal(rows[0].right.noNewline, true);
  assert.equal(rows[0].left.text, 'old');
  assert.equal(hunk.lines[0].text, 'old');
});


test('hunk navigation clamps at boundaries and follows manual scrolling', () => {
  assert.equal(nextHunkIndex(0, 3, -1), 0);
  assert.equal(nextHunkIndex(0, 3, 1), 1);
  assert.equal(nextHunkIndex(2, 3, 1), 2);
  assert.equal(nextHunkIndex(2, 3, -1), 1);
  assert.equal(nextHunkIndex(0, 0, 1), 0);
  assert.equal(hunkAtScroll([], 0, true), 0);
  assert.equal(hunkAtScroll([0, 100, 200], 0, false), 0);
  assert.equal(hunkAtScroll([0, 100, 200], 105, false), 1);
  assert.equal(hunkAtScroll([0, 100, 200], 175, true), 2);
  assert.equal(hunkAtScroll([0, 100, 200], 0, true), 0);
});

test('diff refresh retains both scroll axes, view changes follow the hunk and different files reset', () => {
  const previous = { identity: 'repo:worktree:unstaged:a', mode: 'inline', top: 820, left: 140 };
  assert.deepEqual(diffScrollPosition(previous, previous.identity, 'inline', 24), { top: 820, left: 140 });
  assert.deepEqual(diffScrollPosition(previous, previous.identity, 'split', 480), { top: 480, left: 0 });
  assert.deepEqual(diffScrollPosition(previous, previous.identity, 'hunk', -20), { top: 0, left: 0 });
  for (const identity of ['repo:worktree:unstaged:b', 'repo:worktree:staged:a', 'repo:commit:staged:a', 'other:worktree:unstaged:a']) {
    assert.deepEqual(diffScrollPosition(previous, identity, 'inline', 480), { top: 0, left: 0 });
  }
  assert.deepEqual(previous, { identity: 'repo:worktree:unstaged:a', mode: 'inline', top: 820, left: 140 });
});
