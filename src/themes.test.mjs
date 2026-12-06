import test from 'node:test';
import assert from 'node:assert/strict';
import { contrastRatio, onLaneInk, onLaneVar, themeLanes, themes } from './themes.ts';

test('contrast ratio follows WCAG 2', () => {
  assert.equal(contrastRatio('#000000', '#ffffff'), 21);
  assert.equal(contrastRatio('#777777', '#777777'), 1);
});

test('labels filled with any lane color of any theme keep readable text', () => {
  for (const theme of themes) {
    for (const lane of themeLanes(theme)) {
      const ink = onLaneInk(lane, theme.bg, theme.text);
      assert.ok(contrastRatio(lane, ink) >= 4.5, `${theme.id} ${lane} on ${ink}`);
    }
  }
});

test('lane ink prefers the theme colors and falls back to black or white', () => {
  assert.equal(onLaneInk('#57c3a4', '#1c1c1e', '#ececec'), '#1c1c1e');
  assert.equal(onLaneInk('#0969da', '#ffffff', '#1f2328'), '#ffffff');
  assert.equal(onLaneInk('#ea76cb', '#eff1f5', '#4c4f69'), '#000000');
});

test('lane variables pair with their ink variables', () => {
  assert.equal(onLaneVar('var(--lane-3)'), 'var(--on-lane-3)');
  assert.equal(onLaneVar('var(--lane-muted)'), undefined);
});
