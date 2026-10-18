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
});
