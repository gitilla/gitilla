import test from 'node:test';
import assert from 'node:assert/strict';
import { splitRefName, fittingRefs, refBadgeWidth, refsFitWidth } from './refLabels.ts';

test('long ref names are cut in the middle and keep their last words', () => {
  assert.deepEqual(splitRefName('main'), ['main', '']);
  assert.deepEqual(splitRefName('feature/column'), ['feature/column', '']);
  assert.deepEqual(splitRefName('feat/stash-menu-style'), ['feat/stash-', 'menu-style']);
  assert.deepEqual(splitRefName('origin/feat/merge-tool'), ['origin/feat/', 'merge-tool']);
  assert.deepEqual(splitRefName('releaseverylongname2026'), ['releaseverylongna', 'me2026']);
});

test('labels that do not fit move behind the overflow chip, the first one always stays', () => {
  const widths = ['main', 'feat/app-zoom', 'v1.0'].map((name) => refBadgeWidth(name));
  assert.equal(fittingRefs(widths, 1000), 3);
  assert.equal(fittingRefs(widths, widths[0] + 4 + widths[1] + 4 + 40), 2);
  assert.equal(fittingRefs(widths, 60), 1);
  assert.equal(fittingRefs([], 100), 0);
  // The last visible label may shrink, so a long second name does not hide itself behind "+1" when most of it fits.
  const long = [refBadgeWidth('main'), refBadgeWidth('feat/a-very-long-branch-name')];
  assert.equal(fittingRefs(long, long[0] + 4 + 100), 2);
});

test('auto-fit width covers the busiest row', () => {
  const row = [refBadgeWidth('main', 'origin'), refBadgeWidth('feat/stash-menu-style')];
  assert.equal(refsFitWidth([[refBadgeWidth('v1')], row]), Math.ceil(row[0] + row[1] + 4) + 8);
  assert.equal(refsFitWidth([]), 8);
});
