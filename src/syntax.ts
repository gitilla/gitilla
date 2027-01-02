import hljs from "highlight.js/lib/core";
import javascript from "highlight.js/lib/languages/javascript";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import css from "highlight.js/lib/languages/css";
import json from "highlight.js/lib/languages/json";
import rust from "highlight.js/lib/languages/rust";
import python from "highlight.js/lib/languages/python";
import bash from "highlight.js/lib/languages/bash";
import java from "highlight.js/lib/languages/java";
import cpp from "highlight.js/lib/languages/cpp";
import go from "highlight.js/lib/languages/go";
import yaml from "highlight.js/lib/languages/yaml";
import markdown from "highlight.js/lib/languages/markdown";
import sql from "highlight.js/lib/languages/sql";
import type { DiffHunk } from "./diff.ts";

for (const [name, grammar] of Object.entries({
  javascript,
  typescript,
  xml,
  css,
  json,
  rust,
  python,
  bash,
  java,
  cpp,
  go,
  yaml,
  markdown,
  sql,
}))
  hljs.registerLanguage(name, grammar);

const extensions: Record<string, string> = {
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  html: "xml",
  htm: "xml",
  xml: "xml",
  svg: "xml",
  vue: "xml",
  css: "css",
  json: "json",
  rs: "rust",
  py: "python",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  java: "java",
  c: "cpp",
  h: "cpp",
  cc: "cpp",
  cpp: "cpp",
  hpp: "cpp",
  go: "go",
  yaml: "yaml",
  yml: "yaml",
  md: "markdown",
  markdown: "markdown",
  sql: "sql",
};

const fenceAliases: Record<string, string> = {
  ...extensions,
  javascript: "javascript",
  typescript: "typescript",
  rust: "rust",
  python: "python",
  shell: "bash",
  console: "bash",
  sh: "bash",
  zsh: "bash",
  "c++": "cpp",
  cxx: "cpp",
  golang: "go",
  jsonc: "json",
  plist: "xml",
  xaml: "xml",
};

export function languageForFence(language?: string | null, source?: string): string | null {
  const token =
    language
      ?.trim()
      .split(/[\s,{]/, 1)[0]
      ?.toLowerCase() ?? "";
  if (token) {
    return Object.prototype.hasOwnProperty.call(fenceAliases, token) ? fenceAliases[token] : null;
  }
  const trimmed = source?.trimStart() ?? "";
  if (!trimmed) return null;
  if (trimmed.startsWith("<?xml") || /^<(!DOCTYPE|fontconfig|svg|html)\b/i.test(trimmed))
    return "xml";
  if (/^(?:\$\s+)?(?:sh|bash|zsh|git|brew|npm|pnpm|yarn|cargo|curl|sudo|export)\s+/.test(trimmed))
    return "bash";
  return null;
}

export function highlightCodeBlock(source: string, language?: string | null): string | null {
  if (!source || source.length > 100_000) return null;
  const resolved = languageForFence(language, source);
  if (!resolved) return null;
  return hljs.highlight(source, { language: resolved, ignoreIllegals: true }).value;
}

export function languageForPath(path: string): string | null {
  const name = path.split("/").pop()?.toLowerCase() ?? "";
  if ([".bashrc", ".zshrc", ".bash_profile"].includes(name)) return "bash";
  const extension = name.split(".").pop() ?? "";
  return Object.prototype.hasOwnProperty.call(extensions, extension) ? extensions[extension] : null;
}

// Highlight.js escapes source text; balance only its generated span tags at row boundaries.
export function highlightedLines(source: string, language: string): string[] {
  const html = hljs.highlight(source, { language, ignoreIllegals: true }).value;
  const spans: string[] = [];
  return html.split("\n").map((line) => {
    const prefix = spans.join("");
    for (const match of line.matchAll(/<span\b[^>]*>|<\/span>/g)) {
      if (match[0] === "</span>") spans.pop();
      else spans.push(match[0]);
    }
    return prefix + line + "</span>".repeat(spans.length);
  });
}

export type HighlightedDiff = { old: Map<number, string>; new: Map<number, string> };
export function highlightDiff(
  hunks: DiffHunk[],
  path: string,
  originalPath?: string | null,
  options?: { chunkLarge?: boolean },
): HighlightedDiff {
  const result: HighlightedDiff = { old: new Map(), new: new Map() };
  const chunkLarge = options?.chunkLarge ?? false;
  const maxChunkLines = 500;
  const maxTotalChars = 600_000;
  let totalChars = 0;

  for (const hunk of hunks) {
    for (const side of ["old", "new"] as const) {
      const language = languageForPath(side === "old" ? (originalPath ?? path) : path);
      if (!language) continue;
      const lines = hunk.lines.filter(
        (line) => line.kind === "context" || line.kind === (side === "old" ? "removed" : "added"),
      );
      if (!lines.length || lines.some((line) => line.text.length > 10_000)) continue;
      const source = lines.map((line) => line.text).join("\n");
      if (!chunkLarge) {
        if (source.length > 100_000) continue;
        const highlighted = highlightedLines(source, language);
        lines.forEach((line, index) => {
          const number = side === "old" ? line.oldLine : line.newLine;
          if (number !== null) result[side].set(number, highlighted[index]);
        });
        continue;
      }
      if (totalChars + source.length > maxTotalChars) continue;
      totalChars += source.length;
      if (source.length <= 100_000) {
        const highlighted = highlightedLines(source, language);
        lines.forEach((line, index) => {
          const number = side === "old" ? line.oldLine : line.newLine;
          if (number !== null) result[side].set(number, highlighted[index]);
        });
      } else {
        for (let offset = 0; offset < lines.length; offset += maxChunkLines) {
          const slice = lines.slice(offset, offset + maxChunkLines);
          const chunkSource = slice.map((line) => line.text).join("\n");
          if (chunkSource.length > 100_000) continue;
          const highlighted = highlightedLines(chunkSource, language);
          slice.forEach((line, index) => {
            const number = side === "old" ? line.oldLine : line.newLine;
            if (number !== null) result[side].set(number, highlighted[index]);
          });
        }
      }
    }
  }
  return result;
}
