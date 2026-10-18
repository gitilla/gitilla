import test from 'node:test';
import assert from 'node:assert/strict';
import { fuzzyMatch } from './fuzzy.ts';

test('fuzzy matching finds letters in order and marks them', () => {
  assert.deepEqual(fuzzyMatch('Salva in uno stash', 'stsh').marks, [0, 14, 16, 17]);
  assert.equal(fuzzyMatch('Push', 'hsup'), null);
  assert.deepEqual(fuzzyMatch('Pull', ''), { score: 0, marks: [] });
});

test('fuzzy matching prefers word starts and consecutive letters', () => {
  assert(fuzzyMatch('feature/login', 'login').score > fuzzyMatch('fix/long-index', 'login').score);
  assert(fuzzyMatch('Crea branch', 'cb').score > fuzzyMatch('Accoda bozza', 'cb').score);
});
