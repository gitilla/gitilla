import test from "node:test";
import assert from "node:assert/strict";
import { bitbucketError, inOrder, readBitbucketAccount, usableRemotes } from "./bitbucket.ts";

test("Bitbucket account metadata never keeps the token", () => {
  assert.deepEqual(
    readBitbucketAccount(JSON.stringify({ name: "Sara", username: "sara", token: "secret" })),
    { name: "Sara", username: "sara" },
  );
  for (const raw of [null, "null", "broken", '{"name":"Sara"}'])
    assert.equal(readBitbucketAccount(raw), null);
});

test("Bitbucket errors without a code are internal", () => {
  assert.equal(bitbucketError({ code: "unauthorized" }).code, "unauthorized");
  assert.equal(bitbucketError("boom").code, "internal");
});

test("a disconnect waits for a slow connect, even one that fails", async () => {
  for (const fails of [false, true]) {
    let account = "old";
    let answer;
    const connect = inOrder(() =>
      new Promise((resolve, reject) => {
        answer = fails ? reject : resolve;
      }).then(() => {
        account = "new";
      }),
    );
    const disconnect = inOrder(async () => {
      account = null;
    });
    await new Promise((resolve) => setTimeout(resolve));
    assert.equal(account, "old");
    answer(new Error("refused"));
    await connect.catch(() => {});
    await disconnect;
    assert.equal(account, null);
  }
});

test("a mirror is used until Bitbucket is connected", () => {
  const origin = { provider: "bitbucket" };
  const mirror = { provider: "github" };
  assert.deepEqual(usableRemotes([origin, mirror], false), [mirror]);
  assert.deepEqual(usableRemotes([origin, mirror], true), [origin, mirror]);
  assert.deepEqual(usableRemotes([origin], false), [origin]);
});
