import { test } from "node:test";
import assert from "node:assert/strict";
import { parseInline, parseMarkdown, safeMarkdownHref } from "./markdown.ts";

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
      { text: "[shot]", href: "https://example.com/a.png" },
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

test("inline link regex completes in linear time on pathological unclosed parentheses", () => {
  const hostile = `[setup guide](https://github.com/gitilla/gitilla/${"a".repeat(2000)}(`;
  const start = performance.now();
  const tokens = parseInline(hostile);
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 50, `Expected linear time, took ${elapsed.toFixed(1)}ms`);
  assert.ok(tokens.length > 0);
});
