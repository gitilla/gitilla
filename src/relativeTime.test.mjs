import test from 'node:test';
import assert from 'node:assert/strict';
import { formatRelativeTime } from './relativeTime.ts';

test('recent dates are relative, older ones show the year only when it differs', () => {
  const now = new Date(2026, 9, 18, 12).getTime();
  assert.equal(formatRelativeTime(now - 20_000, 'it-IT', now), 'ora');
  assert.equal(formatRelativeTime(now - 2 * 3600_000, 'it-IT', now), '2 ore fa');
  assert.equal(formatRelativeTime(now - 86400_000, 'en-US', now), 'yesterday');
  assert.equal(formatRelativeTime(new Date(2026, 8, 12).getTime(), 'it-IT', now), '12 set');
  assert.equal(formatRelativeTime(new Date(2025, 10, 4).getTime(), 'en-US', now), 'Nov 4, 2025');
});
