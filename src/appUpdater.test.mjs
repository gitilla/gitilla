import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_CHECK_INTERVAL_MS,
  RELEASES_URL,
  computeDownloadPercent,
  formatVersion,
  shouldAutoCheck,
} from './appUpdater.ts';

test('computeDownloadPercent clamps values and handles missing totals', () => {
  assert.equal(computeDownloadPercent(0, 1000), 0);
  assert.equal(computeDownloadPercent(420, 1000), 42);
  assert.equal(computeDownloadPercent(1500, 1000), 100);
  assert.equal(computeDownloadPercent(500, null), null);
  assert.equal(computeDownloadPercent(500, 0), null);
});

test('shouldAutoCheck respects the cooldown interval', () => {
  const now = 1_700_000_000_000;
  assert.equal(shouldAutoCheck(null, now), true);
  assert.equal(shouldAutoCheck(now - 60_000, now), false);
  assert.equal(shouldAutoCheck(now - AUTO_CHECK_INTERVAL_MS, now), true);
  assert.equal(shouldAutoCheck(now - AUTO_CHECK_INTERVAL_MS - 1, now), true);
});

test('formatVersion normalizes leading v prefix and points to official releases', () => {
  assert.equal(formatVersion('0.6.0'), 'v0.6.0');
  assert.equal(formatVersion('v0.7.0'), 'v0.7.0');
  assert.equal(formatVersion('  '), '');
  assert.equal(RELEASES_URL, 'https://github.com/gitilla/gitilla/releases');
});
