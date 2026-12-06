import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_CHECK_INTERVAL_MS,
  DEFAULT_UPDATE_CHECK_INTERVAL,
  RELEASES_URL,
  computeDownloadPercent,
  formatVersion,
  parseUpdateCheckInterval,
  shouldAutoCheck,
  updateIntervalMs,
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

test('update check interval parsing and durations cover all options safely', () => {
  assert.equal(DEFAULT_UPDATE_CHECK_INTERVAL, '30m');
  assert.equal(parseUpdateCheckInterval('15m'), '15m');
  assert.equal(parseUpdateCheckInterval('1h'), '1h');
  assert.equal(parseUpdateCheckInterval('manual'), 'manual');
  assert.equal(parseUpdateCheckInterval('bogus'), DEFAULT_UPDATE_CHECK_INTERVAL);
  assert.equal(parseUpdateCheckInterval(null), DEFAULT_UPDATE_CHECK_INTERVAL);
  assert.equal(updateIntervalMs('15m'), 15 * 60 * 1000);
  assert.equal(updateIntervalMs('30m'), 30 * 60 * 1000);
  assert.equal(updateIntervalMs('1h'), 60 * 60 * 1000);
  assert.equal(updateIntervalMs('6h'), 6 * 60 * 60 * 1000);
  assert.equal(updateIntervalMs('manual'), null);
});

test('formatVersion normalizes leading v prefix and points to official releases', () => {
  assert.equal(formatVersion('0.6.0'), 'v0.6.0');
  assert.equal(formatVersion('v0.7.0'), 'v0.7.0');
  assert.equal(formatVersion('  '), '');
  assert.equal(RELEASES_URL, 'https://github.com/gitilla/gitilla/releases');
});
