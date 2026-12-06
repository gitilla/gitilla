import test from 'node:test';
import assert from 'node:assert/strict';
import { readGitAccounts, isActiveGitAccount } from './gitAccounts.ts';

test('account profiles restore valid identities and ignore malformed saved data', () => {
  const accounts = [{ id: 'personal', name: 'Angelo', email: 'angelo@example.com', sshKeyPath: '/keys/personal' }, null, { id: '', name: 'bad', email: 'bad', sshKeyPath: '' }];
  assert.deepEqual(readGitAccounts(JSON.stringify(accounts)), [accounts[0]]);
  assert.deepEqual(readGitAccounts('{'), []);
  assert.deepEqual(readGitAccounts('null'), []);
});

test('selected account badge requires the saved identity and key to match the repository', () => {
  const account = { id: 'work', name: 'Company', email: 'work@example.test', sshKeyPath: '/keys/work' };
  assert.equal(isActiveGitAccount(account, account), true);
  assert.equal(isActiveGitAccount({ ...account, email: 'updated@example.test' }, account), false);
  assert.equal(isActiveGitAccount({ ...account, sshKeyPath: '/keys/other' }, account), false);
  assert.equal(isActiveGitAccount(account, null), false);
  assert.equal(isActiveGitAccount({ ...account, sshForHttps: true }, account), false);
  assert.equal(isActiveGitAccount({ ...account, sshForHttps: true }, { ...account, sshForHttps: true }), true);
  // Without a key the option has no effect, so it does not need applying again.
  assert.equal(isActiveGitAccount({ ...account, sshKeyPath: '', sshForHttps: true }, { ...account, sshKeyPath: null }), true);
});

test('the SSH for HTTPS option is kept only when it is on', () => {
  const saved = [{ id: 'a', name: 'A', email: 'a@example.test', sshKeyPath: '/k', sshForHttps: true }, { id: 'b', name: 'B', email: 'b@example.test', sshKeyPath: '/k', sshForHttps: 'yes' }];
  assert.deepEqual(readGitAccounts(JSON.stringify(saved)).map((account) => account.sshForHttps), [true, undefined]);
});
