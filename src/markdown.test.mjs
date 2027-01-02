import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseInline,
  parseMarkdown,
  resolveMarkdownImageUrl,
  safeMarkdownHref,
} from "./markdown.ts";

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
  assert.equal(
    safeMarkdownHref("https://github.com/gitilla/gitilla"),
    "https://github.com/gitilla/gitilla",
  );
  assert.equal(safeMarkdownHref("javascript:alert(1)"), null);
  assert.equal(safeMarkdownHref("https://user:pass@example.com/"), null);
  // Inline code containing HTML comments or <br> stays literal.
  assert.deepEqual(parseMarkdown("Use `<br>` and `<!-- comment -->` verbatim."), [
    { kind: "paragraph", text: "Use `<br>` and `<!-- comment -->` verbatim." },
  ]);

  assert.deepEqual(
    parseInline(
      "See [docs](https://en.wikipedia.org/wiki/Git_(software)), ![shot](https://example.com/a.png), ~~old~~ `**raw**`, snake_case_name, _em_ and https://gitilla.dev.",
    ),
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
    parseInline(
      '<a href="https://example.com/run"><img alt="CI &amp; Tests" src="https://example.com/badge.svg?a=1&amp;b=2"></a>',
    ),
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
    parseInline(
      '[![build](https://img.shields.io/badge/ci-ok-green.svg "status")](https://github.com/gitilla/gitilla)',
    ),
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
    parseMarkdown(
      '<picture><source media="(prefers-color-scheme: dark)" srcset="https://example.com/dark.png"><img alt="Graph" src="https://example.com/light.png" /></picture>',
    ),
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

test("parses Dependabot-style safe HTML blocks (<details>, <blockquote>, <ul>, <h2>, <p>) and inline tags", () => {
  const md = [
    "Updates actions/checkout from 4 to 7",
    "<details>",
    "<summary>Release notes</summary>",
    '<p><em>Sourced from <a href="https://github.com/actions/checkout/releases">actions/checkout\'s releases</a>.</em></p>',
    "<blockquote>",
    "<h2>v7.0.0</h2>",
    "<ul>",
    '<li>fix by <a href="https://github.com/aiqiaoy"><code>@aiqiaoy</code></a> in <a href="https://redirect.github.com/actions/checkout/pull/2454">actions/checkout#2454</a></li>',
    "</ul>",
    '<p><strong>Full Changelog</strong>: <a href="https://github.com/actions/checkout/compare/v6...v7">v6...v7</a></p>',
    "</blockquote>",
    "</details>",
  ].join("\n");

  const blocks = parseMarkdown(md);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].kind, "paragraph");
  assert.equal(blocks[1].kind, "details");
  assert.equal(blocks[1].summary, "Release notes");
  assert.equal(blocks[1].blocks[0].kind, "paragraph");
  assert.equal(blocks[1].blocks[1].kind, "blockquote");
  assert.equal(blocks[1].blocks[1].blocks?.[0].kind, "heading");
  assert.equal(blocks[1].blocks[1].blocks?.[1].kind, "list");

  // Inline HTML with nested <a> inside <em> and <code> inside <a>
  assert.deepEqual(
    parseInline(
      '<em>Sourced from <a href="https://github.com/actions/checkout/releases">releases</a>.</em>',
    ),
    [
      { text: "Sourced from ", italic: true },
      { text: "releases", href: "https://github.com/actions/checkout/releases", italic: true },
      { text: ".", italic: true },
    ],
  );
  assert.deepEqual(
    parseInline('by <a href="https://github.com/aiqiaoy"><code>@aiqiaoy</code></a>'),
    [{ text: "by " }, { text: "@aiqiaoy", code: true, href: "https://github.com/aiqiaoy" }],
  );
  // Unsafe href in HTML <a> is dropped to plain text
  assert.deepEqual(parseInline('<a href="javascript:alert(1)">bad</a>'), [{ text: "bad" }]);
});

test("backslash escapes print the character and do not start formatting", () => {
  const text = (source) =>
    parseInline(source)
      .map((token) => token.text)
      .join("");
  assert.equal(
    text(String.raw`a \+ b \(c\) \*not italic\* C:\Users`),
    String.raw`a + b (c) *not italic* C:\Users`,
  );
  assert.ok(parseInline(String.raw`\*not italic\* \_nor this\_`).every((token) => !token.italic));
  assert.deepEqual(parseInline(String.raw`**a \(b\)**`), [{ text: "a (b)", bold: true }]);
  assert.deepEqual(parseInline("`a\\_b`"), [{ text: String.raw`a\_b`, code: true }]);
  assert.deepEqual(parseInline(String.raw`[a\_b](https://example.com/a\_b)`), [
    { text: "a_b", href: "https://example.com/a_b" },
  ]);
  assert.deepEqual(parseInline(String.raw`https://example.com/a\_b`), [
    { text: "https://example.com/a_b", href: "https://example.com/a_b" },
  ]);
});

test("pipe tables become table blocks", () => {
  assert.deepEqual(
    parseMarkdown(String.raw`Changes
| Class | From |
|:---|---:|
| ${"`A`"} | ${"`B\\C`"} |
| x \| y |
| 1 | 2 | 3 |
- after | list`),
    [
      { kind: "paragraph", text: "Changes" },
      {
        kind: "table",
        headers: ["Class", "From"],
        rows: [
          ["`A`", "`B\\C`"],
          ["x | y", ""],
          ["1", "2"],
        ],
      },
      { kind: "list", ordered: false, items: ["after | list"] },
    ],
  );
  for (const source of [
    "a | b\nc | d",
    "a | b\n---",
    "| a | b |\n|---|",
    "```\n| a |\n|---|\n```",
  ]) {
    assert.ok(
      parseMarkdown(source).every((block) => block.kind !== "table"),
      source,
    );
  }
});

test("pipe tables stop before HTML blocks containing pipes without a blank line", () => {
  const table = "Stage | Status\n--- | ---\nBuild | OK";
  for (const html of [
    "<pre>git log | head -5 | sort</pre>",
    "<details><summary>Build | Test</summary>\nLogs\n</details>",
    "<p>one | two | three</p>",
    "<h2>Before | After</h2>",
    "<blockquote>one | two</blockquote>",
    "<ul><li>one | two</li></ul>",
    "<table><tr><td>one | two</td></tr></table>",
  ]) {
    assert.deepEqual(
      parseMarkdown(table + "\n" + html),
      [...parseMarkdown(table), ...parseMarkdown(html)],
      html,
    );
  }
  assert.deepEqual(parseMarkdown(table + "\n<strong>Test</strong> | OK")[0].rows[1], [
    "<strong>Test</strong>",
    "OK",
  ]);
});
