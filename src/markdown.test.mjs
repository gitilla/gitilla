import { test } from "node:test";
import assert from "node:assert/strict";
import { parseInline, parseMarkdown, resolveMarkdownImageUrl, safeMarkdownHref } from "./markdown.ts";

test("parses headings, task lists, blockquotes, horizontal rules and fenced code blocks", () => {
  const md = [
    "## Summary",
    "",
    "<!-- template comment -->",
    "",
    "> Important note",
    "",
    "- [x] Done item",
    "- [ ] Pending item",
    "",
    "---",
    "",
    "```rust",
    "<!-- keep inside code -->",
    "fn main() {}",
    "```",
  ].join("\n");

  assert.deepEqual(parseMarkdown(md), [
    { kind: "heading", level: 2, text: "Summary" },
    { kind: "blockquote", text: "Important note" },
    { kind: "list", ordered: false, items: ["Done item", "Pending item"], checks: [true, false] },
    { kind: "hr" },
    { kind: "code", text: "<!-- keep inside code -->\nfn main() {}", language: "rust" },
  ]);
});

test("preserves line breaks when breaks option is enabled and converts <br> tags", () => {
  const blocks = parseMarkdown("first line\nsecond line<br/>third line", { breaks: true });
  assert.deepEqual(blocks, [
    {
      kind: "paragraph",
      text: "first line second line third line",
      lines: ["first line", "second line", "third line"],
    },
  ]);
});

test("parses inline links, images, bare URLs, strikethrough, emphasis and keeps snake_case literal", () => {
  assert.equal(safeMarkdownHref("https://github.com/gitilla/gitilla"), "https://github.com/gitilla/gitilla");
  assert.equal(safeMarkdownHref("javascript:alert(1)"), null);
  assert.equal(safeMarkdownHref("https://user:pass@example.com/"), null);
  // Inline code containing HTML comments or <br> stays literal.
  assert.deepEqual(parseMarkdown("Use `<br>` and `<!-- comment -->` verbatim."), [
    { kind: "paragraph", text: "Use `<br>` and `<!-- comment -->` verbatim." },
  ]);

  assert.deepEqual(
    parseInline("See [docs](https://en.wikipedia.org/wiki/Git_(software)), ![shot](https://example.com/a.png), ~~old~~ `**raw**`, snake_case_name, _em_ and https://gitilla.dev."),
    [
      { text: "See " },
      { text: "docs", href: "https://en.wikipedia.org/wiki/Git_(software)" },
      { text: ", " },
      { text: "shot", imageSrc: "https://example.com/a.png", imageAlt: "shot" },
      { text: ", " },
      { text: "old", strike: true },
      { text: " " },
      { text: "**raw**", code: true },
      { text: ", snake_case_name, " },
      { text: "em", italic: true },
      { text: " and " },
      { text: "https://gitilla.dev", href: "https://gitilla.dev/" },
      { text: "." },
    ],
  );

  // Unsafe links fall back to plain label text without href.
  assert.deepEqual(parseInline("[click](javascript:alert(1))"), [{ text: "click" }]);
});

test("parses HTML img tags, linked images, picture wrappers and avoids swallowing quotes on bare URLs", () => {
  const githubTag =
    '<img width="2940" height="1016" alt="image" src="https://github.com/user-attachments/assets/c45dd99c-4326-40b4-8668-70ab5ce5f0ce" />';
  assert.deepEqual(parseInline(githubTag), [
    {
      text: "image",
      imageSrc: "https://github.com/user-attachments/assets/c45dd99c-4326-40b4-8668-70ab5ce5f0ce",
      imageAlt: "image",
      imageWidth: 2940,
      imageHeight: 1016,
    },
  ]);

  // Decodes HTML entities inside src/alt and supports linked HTML + Markdown images.
  assert.deepEqual(
    parseInline('<a href="https://example.com/run"><img alt="CI &amp; Tests" src="https://example.com/badge.svg?a=1&amp;b=2"></a>'),
    [
      {
        text: "CI & Tests",
        imageSrc: "https://example.com/badge.svg?a=1&b=2",
        imageAlt: "CI & Tests",
        href: "https://example.com/run",
      },
    ],
  );
  assert.deepEqual(
    parseInline('[![build](https://img.shields.io/badge/ci-ok-green.svg "status")](https://github.com/gitilla/gitilla)'),
    [
      {
        text: "build",
        imageSrc: "https://img.shields.io/badge/ci-ok-green.svg",
        imageAlt: "build",
        href: "https://github.com/gitilla/gitilla",
      },
    ],
  );

  // <picture> and <source> wrappers are stripped outside backticks so the fallback <img> renders.
  assert.deepEqual(
    parseMarkdown('<picture><source media="(prefers-color-scheme: dark)" srcset="https://example.com/dark.png"><img alt="Graph" src="https://example.com/light.png" /></picture>'),
    [{ kind: "paragraph", text: '<img alt="Graph" src="https://example.com/light.png" />' }],
  );

  // Inline code keeps HTML img literal.
  assert.deepEqual(parseInline('Use `<img src="https://example.com/a.png" />` here.'), [
    { text: "Use " },
    { text: '<img src="https://example.com/a.png" />', code: true },
    { text: " here." },
  ]);

  // Bare URLs inside quotes do not include the closing quote.
  assert.deepEqual(parseInline('src="https://example.com/a.png"'), [
    { text: 'src="' },
    { text: "https://example.com/a.png", href: "https://example.com/a.png" },
    { text: '"' },
  ]);

  // Unsafe img src falls back to plain alt text without imageSrc.
  assert.deepEqual(parseInline('<img alt="bad" src="javascript:alert(1)" />'), [{ text: "bad" }]);
});

test("resolves relative forge image URLs for GitLab and Forgejo", () => {
  assert.equal(
    resolveMarkdownImageUrl("/uploads/abc123/shot.png", {
      forgeProvider: "gitlab",
      imageBaseUrl: "https://gitlab.example.com/group/sub/repo/-/issues/42",
    }),
    "https://gitlab.example.com/group/sub/repo/uploads/abc123/shot.png",
  );
  assert.equal(
    resolveMarkdownImageUrl("/attachments/uuid-1", {
      forgeProvider: "forgejo",
      forgeInstance: "https://git.example.com/code/",
    }),
    "https://git.example.com/code/attachments/uuid-1",
  );
  assert.equal(
    resolveMarkdownImageUrl("/code/attachments/uuid-2", {
      forgeProvider: "forgejo",
      forgeInstance: "https://git.example.com/code/",
    }),
    "https://git.example.com/code/attachments/uuid-2",
  );
  assert.equal(
    resolveMarkdownImageUrl("data:image/png;base64,AAAA", {
      forgeProvider: "github",
      imageBaseUrl: "https://github.com/gitilla/gitilla/issues/17",
    }),
    null,
  );
});

test("inline link regex completes in linear time on pathological unclosed parentheses", () => {
  const hostile = `[setup guide](https://github.com/gitilla/gitilla/${"a".repeat(2000)}(`;
  const start = performance.now();
  const tokens = parseInline(hostile);
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 50, `Expected linear time, took ${elapsed.toFixed(1)}ms`);
  assert.ok(tokens.length > 0);
});
