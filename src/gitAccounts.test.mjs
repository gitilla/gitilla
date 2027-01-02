import test from "node:test";
import assert from "node:assert/strict";
import { readGitAccounts, isActiveGitAccount, sshAgentKeyLabel } from "./gitAccounts.ts";

test("account profiles restore valid identities and ignore malformed saved data", () => {
  const accounts = [
    { id: "personal", name: "Angelo", email: "angelo@example.com", sshKeyPath: "/keys/personal" },
    null,
    { id: "", name: "bad", email: "bad", sshKeyPath: "" },
  ];
  assert.deepEqual(readGitAccounts(JSON.stringify(accounts)), [accounts[0]]);
  assert.deepEqual(readGitAccounts("{"), []);
  assert.deepEqual(readGitAccounts("null"), []);
});

test("selected account badge requires the saved identity and key to match the repository", () => {
  const account = {
    id: "work",
    name: "Company",
    email: "work@example.test",
    sshKeyPath: "/keys/work",
  };
  assert.equal(isActiveGitAccount(account, account), true);
  assert.equal(isActiveGitAccount({ ...account, email: "updated@example.test" }, account), false);
  assert.equal(isActiveGitAccount({ ...account, sshKeyPath: "/keys/other" }, account), false);
  assert.equal(isActiveGitAccount(account, null), false);
  assert.equal(isActiveGitAccount({ ...account, sshForHttps: true }, account), false);
  assert.equal(
    isActiveGitAccount({ ...account, sshForHttps: true }, { ...account, sshForHttps: true }),
    true,
  );
  // Without a key the option has no effect, so it does not need applying again.
  assert.equal(
    isActiveGitAccount(
      { ...account, sshKeyPath: "", sshForHttps: true },
      { ...account, sshKeyPath: null },
    ),
    true,
  );
});

test("an account on the SSH agent matches by agent key and ignores the key file", () => {
  const account = {
    id: "agent",
    name: "A",
    email: "a@example.test",
    sshKeyPath: "",
    sshAgent: true,
    sshAgentKey: "ssh-ed25519 AAAA",
  };
  const current = { ...account, sshKeyPath: null };
  assert.equal(isActiveGitAccount(account, current), true);
  assert.equal(isActiveGitAccount({ ...account, sshAgentKey: undefined }, current), false);
  assert.equal(
    isActiveGitAccount({ ...account, sshAgentKey: undefined }, { ...current, sshAgentKey: null }),
    true,
  );
  assert.equal(isActiveGitAccount(account, { ...current, sshAgent: false }), false);
  assert.equal(
    isActiveGitAccount({ ...account, sshForHttps: true }, { ...current, sshForHttps: true }),
    true,
  );
  assert.deepEqual(
    readGitAccounts(JSON.stringify([account, { ...account, sshAgent: "yes" }])).map((entry) => [
      entry.sshAgent,
      entry.sshAgentKey,
    ]),
    [
      [true, "ssh-ed25519 AAAA"],
      [undefined, undefined],
    ],
  );
});

test("the name of the agent key is kept for the card and does not affect what is applied", () => {
  const account = {
    id: "agent",
    name: "A",
    email: "a@example.test",
    sshKeyPath: "",
    sshAgent: true,
    sshAgentKey: "ssh-ed25519 AAAA",
    sshAgentKeyName: "Work key",
  };
  assert.deepEqual(readGitAccounts(JSON.stringify([account])), [account]);
  assert.equal(
    isActiveGitAccount(account, { ...account, sshKeyPath: null, sshAgentKeyName: undefined }),
    true,
  );
});

test("agent keys with the same name are told apart by their fingerprint", () => {
  const keys = [
    ["ssh-rsa A", "Work"],
    ["ssh-rsa B", "Work"],
    ["ssh-rsa C", "Home"],
  ].map(([publicKey, name], index) => ({
    publicKey,
    name,
    fingerprint: `SHA256:${index}23456789abcdef`,
  }));
  assert.deepEqual(
    keys.map((key) => sshAgentKeyLabel(key, keys)),
    ["Work (SHA256:023456789abc…)", "Work (SHA256:123456789abc…)", "Home"],
  );
});

test("the SSH for HTTPS option is kept only when it is on", () => {
  const saved = [
    { id: "a", name: "A", email: "a@example.test", sshKeyPath: "/k", sshForHttps: true },
    { id: "b", name: "B", email: "b@example.test", sshKeyPath: "/k", sshForHttps: "yes" },
  ];
  assert.deepEqual(
    readGitAccounts(JSON.stringify(saved)).map((account) => account.sshForHttps),
    [true, undefined],
  );
});
