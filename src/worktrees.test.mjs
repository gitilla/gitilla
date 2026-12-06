import { test } from 'node:test';
import assert from 'node:assert/strict';
import { folderName, staleWorktrees, worktreeWips, worktreeFamily, isLinkedWorktree, groupWorktreeTabs } from './worktrees.ts';

const worktree = (path, extra = {}) => ({ path, head: 'a'.repeat(40), branch: 'main', main: false, current: false, bare: false, locked: null, prunable: false, changes: 0, ...extra });

test('folder names read the same with either separator', () => {
  assert.equal(folderName('/w/shop/checkout.worktrees/feature-login'), 'feature-login');
  assert.equal(folderName('C:\\work\\shop\\review\\'), 'review');
});

test('prune drops only missing worktrees that are not locked', () => {
  const list = [worktree('/a', { prunable: true }), worktree('/b', { prunable: true, locked: 'usb' }), worktree('/c')];
  assert.deepEqual(staleWorktrees(list).map((item) => item.path), ['/a']);
});

test('the graph shows a WIP row only for other worktrees with changes', () => {
  const list = [worktree('/main', { main: true, current: true, changes: 4 }), worktree('/dirty', { changes: 2 }), worktree('/clean'), worktree('/gone', { prunable: true, changes: 1 }), worktree('/unknown', { changes: null })];
  assert.deepEqual(worktreeWips(list).map((item) => item.path), ['/dirty']);
});

test('tabs of the same repository share the common git dir on every platform', () => {
  assert.equal(worktreeFamily('/w/checkout/.git'), '/w/checkout/.git');
  assert.equal(worktreeFamily('/w/checkout/.git/worktrees/feature-login'), '/w/checkout/.git');
  assert.equal(worktreeFamily('C:\\w\\checkout\\.git\\worktrees\\review'), 'C:/w/checkout/.git');
  assert.equal(isLinkedWorktree('/w/checkout/.git/worktrees/x'), true);
  assert.equal(isLinkedWorktree('/w/checkout/.git'), false);
});

test('worktree tabs follow the first tab of their repository', () => {
  const tabs = ['/w/checkout/.git/worktrees/login', '/w/gateway/.git', '/w/checkout/.git', '/w/checkout/.git/worktrees/hotfix'];
  const grouped = groupWorktreeTabs(tabs, (tab) => tab);
  assert.deepEqual(grouped.map(({ tab, attached }) => [tab.split('/').pop(), attached]), [['.git', false], ['login', true], ['hotfix', true], ['.git', false]]);
  assert.deepEqual(groupWorktreeTabs([], (tab) => tab), []);
  // Without the main worktree open, the first linked one leads its group.
  assert.deepEqual(groupWorktreeTabs(['/w/a/.git/worktrees/x', '/w/a/.git/worktrees/y'], (tab) => tab).map(({ attached }) => attached), [false, true]);
});
