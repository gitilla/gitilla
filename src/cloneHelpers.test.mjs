import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCloneProgress,
  cloneName,
  formatElapsed,
  parseCloneUrlBadge,
  recentParentFolders,
  stepState,
} from './cloneHelpers.ts';

test('parseCloneUrlBadge detects SSH, HTTPS and local paths', () => {
  assert.deepEqual(
    parseCloneUrlBadge('ssh://git@gitlab.example.com:10022/team/demo.git'),
    { protocol: 'SSH', host: 'gitlab.example.com:10022' },
  );
  assert.deepEqual(
    parseCloneUrlBadge('git@github.com:org/repo.git'),
    { protocol: 'SSH', host: 'github.com' },
  );
  assert.deepEqual(
    parseCloneUrlBadge('https://github.com/org/repo.git'),
    { protocol: 'HTTPS', host: 'github.com' },
  );
  assert.deepEqual(
    parseCloneUrlBadge('/Users/me/code/repo'),
    { protocol: 'Local', host: null },
  );
  assert.equal(parseCloneUrlBadge(''), null);
});

test('cloneName extracts folder name from URLs', () => {
  assert.equal(cloneName('ssh://git@gitlab.example.com:10022/team/demo.git'), 'antimo');
  assert.equal(cloneName('https://github.com/org/my-app/'), 'my-app');
});

test('recentParentFolders deduplicates and prioritizes saved parent', () => {
  const folders = recentParentFolders(
    [
      '/Users/me/Desktop/work/gitilla',
      '/Users/me/Desktop/work/other',
      '/Users/me/Desktop/my workspace/demo',
    ],
    '/Users/me/Desktop/my workspace',
  );
  assert.deepEqual(folders, ['/Users/me/Desktop/my workspace', '/Users/me/Desktop/work']);
});

test('applyCloneProgress tracks phases, stats and logs cleanly', () => {
  const initial = {
    id: '1',
    url: 'ssh://git@example.com/repo.git',
    parent: '/tmp',
    name: 'repo',
    destination: '/tmp/repo',
    startedAt: 0,
    phase: 'connecting',
    percent: null,
    received: null,
    speed: null,
    detail: '',
    logs: [],
    reachedPhaseOrder: 0,
    cancelling: false,
  };
  const counting = applyCloneProgress(initial, {
    phase: 'counting',
    percent: 100,
    received: null,
    speed: null,
    detail: 'remote: Counting objects: 100% (100/100), done.',
    line: 'remote: Counting objects: 100% (100/100), done.',
  });
  assert.equal(stepState(counting, 'connecting'), 'done');
  assert.equal(stepState(counting, 'counting'), 'active');
  assert.equal(counting.logs.length, 1);

  const receiving = applyCloneProgress(counting, {
    phase: 'receiving',
    percent: 64,
    received: '48.20 MiB',
    speed: '6.40 MiB/s',
    detail: 'Receiving objects: 64%',
    line: null,
  });
  assert.equal(stepState(receiving, 'counting'), 'done');
  assert.equal(stepState(receiving, 'receiving'), 'active');
  assert.equal(receiving.percent, 64);
  assert.equal(receiving.received, '48.20 MiB');
  assert.equal(receiving.speed, '6.40 MiB/s');
  assert.equal(receiving.logs.length, 1);
  assert.equal(formatElapsed(18_400), '00:18');
  assert.equal(formatElapsed(125_000), '02:05');
});
