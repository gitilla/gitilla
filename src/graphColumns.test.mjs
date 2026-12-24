import test from 'node:test';
import assert from 'node:assert/strict';
import { readGraphColumns, fitGraphColumns } from './graphColumns.ts';

test('manual column sizes survive a reload and take priority over automatic fitting', () => {
  const columns = readGraphColumns(null);
  const ids = Object.keys(columns);
  for (const id of ids) {
    const saved = readGraphColumns(JSON.stringify({ [id]: { width: 320, manual: true } }));
    for (const panel of [520, 1600]) {
      assert.equal(fitGraphColumns(ids, saved, panel, 112, 46).widths[id], 320, id);
    }
  }
  assert.equal(fitGraphColumns(ids, columns, 520, 112, 46).compactAuthor, true);
});
