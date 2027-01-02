import { test } from "node:test";
import assert from "node:assert/strict";
import {
  languageForPath,
  languageForFence,
  highlightCodeBlock,
  highlightedLines,
  highlightDiff,
} from "./syntax.ts";
import { parsePatch } from "./diff.ts";

test("detects code languages from paths and leaves unknown files plain", () => {
  for (const [path, language] of [
    ["src/App.TSX", "typescript"],
    ["src/lib.rs", "rust"],
    ["page.html", "xml"],
    ["config.json", "json"],
    ["script.py", "python"],
    [".zshrc", "bash"],
  ])
    assert.equal(languageForPath(path), language);
  assert.equal(languageForPath("notes.txt"), null);
  assert.equal(languageForPath("LICENSE"), null);
  assert.equal(languageForPath("file.constructor"), null);
  assert.equal(languageForPath("file.__proto__"), null);
});

test("highlights keywords, strings and numbers without changing source", () => {
  const [html] = highlightedLines('const answer = "hello" + 42;', "typescript");
  assert.match(html, /hljs-keyword/);
  assert.match(html, /hljs-string/);
  assert.match(html, /hljs-number/);
  assert.equal(
    html.replace(/<[^>]*>/g, "").replaceAll("&quot;", '"'),
    'const answer = "hello" + 42;',
  );
});

test("multiline tokens are balanced individually for every diff row", () => {
  const lines = highlightedLines("/* first\nsecond\nlast */\nconst ready = true;", "typescript");
  assert.match(lines[1], /^<span class="hljs-comment">second<\/span>$/);
  for (const line of lines)
    assert.equal((line.match(/<span\b/g) ?? []).length, (line.match(/<\/span>/g) ?? []).length);
  assert.match(lines[3], /hljs-keyword/);
  assert.doesNotMatch(lines[3], /hljs-comment/);
});

test("old and new versions have independent multiline syntax context", () => {
  const hunks = parsePatch("@@ -1,3 +1,3 @@\n-/*\n+const value = 1;\n shared\n-*/\n+value++;\n");
  const result = highlightDiff(hunks, "test.ts");
  assert.match(result.old.get(2), /hljs-comment/);
  assert.doesNotMatch(result.new.get(2), /hljs-comment/);
  const rename = highlightDiff(hunks, "test.ts", "old.txt");
  assert.equal(rename.old.size, 0);
  assert.ok(rename.new.size > 0);
});

test("HTML-looking source remains escaped, including script and event attributes", () => {
  const [html] = highlightedLines('<script>alert("x")</script><img src=x onerror="bad()">', "xml");
  assert.doesNotMatch(html, /<script|<img|<\/script/i);
  assert.match(html, /&lt;/);
  assert.match(html, /&gt;/);
});

test("unsupported files and oversized lines keep plain text with original line numbers", () => {
  const hunks = parsePatch("@@ -0,0 +1 @@\n+const value = 1;\n");
  assert.equal(highlightDiff(hunks, "notes.txt").new.size, 0);
  assert.equal(
    highlightDiff(parsePatch("@@ -0,0 +1 @@\n+" + "x".repeat(10_001) + "\n"), "huge.ts").new.size,
    0,
  );
  assert.equal(hunks[0].lines[0].newLine, 1);
});

test("highlights fenced markdown code blocks by language alias and safe untagged heuristics", () => {
  assert.equal(languageForFence("xml"), "xml");
  assert.equal(languageForFence("sh"), "bash");
  assert.equal(languageForFence("rust"), "rust");
  assert.equal(languageForFence("unknown-lang"), null);
  assert.equal(languageForFence(undefined, '<?xml version="1.0"?><fontconfig/>'), "xml");
  assert.equal(languageForFence(undefined, "sh -c 'ulimit -c 0'"), "bash");
  assert.equal(languageForFence(undefined, "plain error output"), null);

  const xmlHtml = highlightCodeBlock(
    '<?xml version="1.0"?><fontconfig><selectfont/></fontconfig>',
    "xml",
  );
  assert.ok(xmlHtml);
  assert.match(xmlHtml, /hljs-name|hljs-tag/);
  assert.doesNotMatch(xmlHtml, /<fontconfig>/);

  assert.equal(highlightCodeBlock("x".repeat(100_001), "ts"), null);
});
