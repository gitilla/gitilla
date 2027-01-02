import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { authorAvatar, splitCoAuthors } from "./commitAvatars.ts";

test("avatar fallback hashes normalized email without making API requests", async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error("Unexpected lookup");
  };
  try {
    const hash = createHash("sha256").update("author@example.com").digest("hex");
    assert.equal(
      await authorAvatar(" Author@Example.COM "),
      `https://www.gravatar.com/avatar/${hash}?s=48&d=404`,
    );
    assert.equal(await authorAvatar("invalid email"), null);
  } finally {
    globalThis.fetch = previous;
  }
});

test("GitHub photos resolve by commit email without public-repository API access or credentials", async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error("Commit API must not be used");
  };
  try {
    const url = await authorAvatar(" Author+Work@Example.COM ", true);
    assert.equal(
      url,
      "https://avatars.githubusercontent.com/u/e?email=author%2Bwork%40example.com&s=48",
    );
    assert.equal(
      await authorAvatar("123+user@users.noreply.github.com", true),
      "https://avatars.githubusercontent.com/u/e?email=123%2Buser%40users.noreply.github.com&s=48",
    );
    assert.equal(await authorAvatar("bad\nmail@example.com", true), null);
  } finally {
    globalThis.fetch = previous;
  }
});

test("co-author trailers are extracted, deduplicated and removed from the description", () => {
  const result = splitCoAuthors(
    "Body text\n\nCo-authored-by: Ada Lovelace <ada@example.com>\nco-authored-by: Ada <ADA@example.com>\nCo-Authored-By: Me <me@example.com>\nCo-authored-by: Bob <bob@example.com>",
    "me@example.com",
  );
  assert.deepEqual(result.coAuthors, [
    { name: "Ada Lovelace", email: "ada@example.com" },
    { name: "Bob", email: "bob@example.com" },
  ]);
  assert.equal(result.description, "Body text");
  assert.deepEqual(splitCoAuthors("Mentions Co-authored-by: inline <x@y.z>").coAuthors, []);
});
