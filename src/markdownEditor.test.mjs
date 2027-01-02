import assert from "node:assert/strict";
import test from "node:test";
import {
  applyCode,
  applyLinePrefix,
  applyLink,
  applyWrap,
  insertSnippet,
} from "./markdownEditor.ts";

test("applyWrap wraps, selects placeholder, and toggles off when already wrapped", () => {
  const wrapped = applyWrap("hello world", 6, 11, "**");
  assert.equal(wrapped.value, "hello **world**");
  assert.equal(wrapped.selectionStart, 8);
  assert.equal(wrapped.selectionEnd, 13);

  const unwrapped = applyWrap(wrapped.value, wrapped.selectionStart, wrapped.selectionEnd, "**");
  assert.equal(unwrapped.value, "hello world");
  assert.equal(unwrapped.selectionStart, 6);
  assert.equal(unwrapped.selectionEnd, 11);

  const empty = applyWrap("", 0, 0, "*", "*", "italic");
  assert.equal(empty.value, "*italic*");
  assert.equal(empty.selectionStart, 1);
  assert.equal(empty.selectionEnd, 7);
});

test("applyCode chooses inline backticks or fenced block based on newlines", () => {
  const inline = applyCode("call foo here", 5, 8);
  assert.equal(inline.value, "call `foo` here");

  const block = applyCode("const a = 1;\nconst b = 2;", 0, 25);
  assert.equal(block.value, "```\nconst a = 1;\nconst b = 2;\n```");
});

test("applyLink creates Markdown links for selected text or URLs", () => {
  const fromText = applyLink("check docs", 6, 10);
  assert.equal(fromText.value, "check [docs](https://)");
  assert.equal(fromText.value.slice(fromText.selectionStart, fromText.selectionEnd), "https://");

  const fromUrl = applyLink("https://gitilla.dev", 0, 19);
  assert.equal(fromUrl.value, "[link text](https://gitilla.dev)");
  assert.equal(fromUrl.value.slice(fromUrl.selectionStart, fromUrl.selectionEnd), "link text");
});

test("applyLinePrefix toggles headings, quotes, bullets, numbers, and task lists", () => {
  const headed = applyLinePrefix("Summary", 0, 7, "heading");
  assert.equal(headed.value, "### Summary");
  const unheaded = applyLinePrefix(headed.value, 0, headed.value.length, "heading");
  assert.equal(unheaded.value, "Summary");

  const numbered = applyLinePrefix("alpha\nbeta", 0, 10, "numbered");
  assert.equal(numbered.value, "1. alpha\n2. beta");
  const unnumbered = applyLinePrefix(numbered.value, 0, numbered.value.length, "numbered");
  assert.equal(unnumbered.value, "alpha\nbeta");

  const tasked = applyLinePrefix("add tests", 0, 9, "task");
  assert.equal(tasked.value, "- [ ] add tests");
});

test("insertSnippet inserts inline and block snippets at cursor", () => {
  const mention = insertSnippet("Thanks ", 7, 7, "@elena ");
  assert.equal(mention.value, "Thanks @elena ");

  const img = insertSnippet("See below:", 10, 10, "![shot](/uploads/a.png)", { block: true });
  assert.equal(img.value, "See below:\n![shot](/uploads/a.png)");
});
