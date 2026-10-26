import test from 'node:test';
import assert from 'node:assert/strict';
import { findInText, nextMatchIndex } from './textSearch.ts';

test('find in text ignores case and does not overlap matches', () => {
  assert.deepEqual(findInText('Const value = CONST', 'const'), [0, 14]);
  assert.deepEqual(findInText('aaaa', 'aa'), [0, 2]);
  assert.deepEqual(findInText('value', ''), []);
  assert.deepEqual(findInText('value', 'missing'), []);
});

test('match navigation wraps around at both ends', () => {
  assert.equal(nextMatchIndex(2, 3, false), 0);
  assert.equal(nextMatchIndex(0, 3, true), 2);
  assert.equal(nextMatchIndex(1, 3, false), 2);
  assert.equal(nextMatchIndex(-1, 3, false), 0);
  assert.equal(nextMatchIndex(-1, 3, true), 2);
  assert.equal(nextMatchIndex(5, 3, false), 0);
  assert.equal(nextMatchIndex(0, 0, false), -1);
});
