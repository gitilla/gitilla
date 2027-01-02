import test from 'node:test';
import assert from 'node:assert/strict';
import { bitbucketDuration, bitbucketError, bitbucketFinal, createReadCache, inOrder, matchesBitbucketRun, readBitbucketAccount, usableRemotes } from './bitbucket.ts';

test('Bitbucket account metadata never keeps the token', () => {
  assert.deepEqual(
    readBitbucketAccount(JSON.stringify({ name: 'Sara', username: 'sara', token: 'secret' })),
    { name: 'Sara', username: 'sara' },
  );
  for (const raw of [null, 'null', 'broken', '{"name":"Sara"}']) assert.equal(readBitbucketAccount(raw), null);
});

test('Bitbucket errors without a code are internal', () => {
  assert.equal(bitbucketError({ code: 'unauthorized' }).code, 'unauthorized');
  assert.equal(bitbucketError('boom').code, 'internal');
});

test('a disconnect waits for a slow connect, even one that fails', async () => {
  for (const fails of [false, true]) {
    let account = 'old';
    let answer;
    const connect = inOrder(() => new Promise((resolve, reject) => { answer = fails ? reject : resolve; }).then(() => { account = 'new'; }));
    const disconnect = inOrder(async () => { account = null; });
    await new Promise((resolve) => setTimeout(resolve));
    assert.equal(account, 'old');
    answer(new Error('refused'));
    await connect.catch(() => {});
    await disconnect;
    assert.equal(account, null);
  }
});

test('a mirror is used until Bitbucket is connected', () => {
  const origin = { provider: 'bitbucket' };
  const mirror = { provider: 'github' };
  assert.deepEqual(usableRemotes([origin, mirror], false), [mirror]);
  assert.deepEqual(usableRemotes([origin, mirror], true), [origin, mirror]);
  assert.deepEqual(usableRemotes([origin], false), [origin]);
});

test('Bitbucket durations run only while the pipeline does', () => {
  const start = '2026-12-09T08:52:34.625583157Z';
  const now = Date.parse('2026-12-09T08:53:34.625Z');
  assert.equal(bitbucketDuration('success', start, 115, now), 115);
  assert.equal(bitbucketDuration('running', start, null, now), 60);
  assert.equal(bitbucketDuration('manual', start, null, now), null);
  assert.equal(bitbucketDuration('pending', null, null, now), null);
});

test('Bitbucket pipelines are searched by title, branch, commit and number', () => {
  const run = { title: null, pipeline: 'nightly', ref: 'feat/x', sha: 'f4e5696', number: 12 };
  for (const term of ['', 'NIGHT', 'feat', 'f4e', '#12', '12']) assert.equal(matchesBitbucketRun(run, term), true, term);
  assert.equal(matchesBitbucketRun(run, 'main'), false);
});

test('only results that can no longer change are final', () => {
  const start = '2026-12-09T08:00:00Z';
  const at = (seconds) => Date.parse(start) + seconds * 1000;
  assert.equal(bitbucketFinal('success', start, 100, at(120)), null);
  assert.equal(bitbucketFinal('success', start, 100, at(200)), `success|${start}|100`);
  assert.equal(bitbucketFinal('running', start, null, at(999)), null);
  assert.equal(bitbucketFinal('manual', start, 10, at(999)), null);
  assert.equal(bitbucketFinal('skipped', null, null, at(999)), null);
});

test('the read cache drops the oldest entries past its limits', () => {
  const entry = (text) => ({ value: { text }, final: 'x', updated: new Date() });
  const cache = createReadCache(2, 10);
  for (const key of ['a', 'b', 'c']) cache.set(key, entry('1'));
  assert.deepEqual(['a', 'b', 'c'].map((key) => !!cache.get(key)), [false, true, true]);
  cache.set('big', entry('1'.repeat(50)));
  assert.deepEqual(['b', 'c', 'big'].map((key) => !!cache.get(key)), [false, false, true]);
  cache.expire();
  assert.equal(cache.get('big').final, null);
});
