import { createElement, type ReactNode } from "react";
import { useI18n } from "./i18n";
import { highlightedLines, languageForPath } from "./syntax";
import "./FilePreview.css";

export type FileContent = {
  content: string | null;
  dataUrl: string | null;
  binary: boolean;
  tooLarge: boolean;
  image: boolean;
};

function MarkdownPreview({ source }: { source: string }) {
  const blocks: ReactNode[] = [];
  const lines = source.split(/\r?\n/);
  for (let index = 0; index < lines.length; ) {
    const line = lines[index];
    if (!line.trim()) {
      index++;
      continue;
    }
    if (line.startsWith("```")) {
      const code: string[] = [];
      index++;
      while (index < lines.length && !lines[index].startsWith("```")) code.push(lines[index++]);
      if (index < lines.length) index++;
      blocks.push(
        createElement("pre", { key: blocks.length }, createElement("code", null, code.join("\n"))),
      );
    } else if (/^#{1,6} /.test(line)) {
      const level = line.match(/^#+/)![0].length;
      blocks.push(createElement(`h${level}`, { key: blocks.length }, line.slice(level).trim()));
      index++;
    } else if (/^\s*[-*+] /.test(line)) {
      const items: ReactNode[] = [];
      while (index < lines.length && /^\s*[-*+] /.test(lines[index]))
        items.push(
          createElement("li", { key: items.length }, lines[index++].replace(/^\s*[-*+] /, "")),
        );
      blocks.push(createElement("ul", { key: blocks.length }, items));
    } else if (line.startsWith("> ")) {
      const quote: string[] = [];
      while (index < lines.length && lines[index].startsWith("> "))
        quote.push(lines[index++].slice(2));
      blocks.push(createElement("blockquote", { key: blocks.length }, quote.join("\n")));
    } else {
      const paragraph = [line];
      index++;
      while (
        index < lines.length &&
        lines[index].trim() &&
        !/^#{1,6} |^```|^\s*[-*+] |^> /.test(lines[index])
      )
        paragraph.push(lines[index++]);
      blocks.push(createElement("p", { key: blocks.length }, paragraph.join(" ")));
    }
  }
  return <article className="markdown-preview">{blocks}</article>;
}

export default function FilePreview({
  path,
  file,
  syntaxHighlighting,
  lineNumbers,
  codeOnly = false,
}: {
  path: string;
  file: FileContent;
  syntaxHighlighting: boolean;
  lineNumbers: boolean;
  codeOnly?: boolean;
}) {
  const { t } = useI18n();
  const extension = path.split(".").pop()?.toLowerCase();
  if (file.tooLarge) return <p className="diff-message">{t("filePreview.tooLarge")}</p>;
  if (!codeOnly && file.image && file.dataUrl)
    return (
      <div className="image-preview">
        <img src={file.dataUrl} alt={t("filePreview.label", { path })} />
      </div>
    );
  if (file.binary || file.content === null)
    return <p className="diff-message">{t("filePreview.unavailable")}</p>;
  if (!codeOnly && (extension === "html" || extension === "htm"))
    return (
      <iframe
        className="html-preview"
        title={t("filePreview.label", { path })}
        sandbox=""
        srcDoc={`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">${file.content}`}
      />
    );
  if (!codeOnly && (extension === "md" || extension === "markdown"))
    return <MarkdownPreview source={file.content} />;
  if (!codeOnly) return <p className="diff-message">{t("filePreview.unsupportedType")}</p>;
  const language = languageForPath(path);
  const sourceLines = file.content.split(/\r?\n/);
  const highlighted =
    syntaxHighlighting && language && file.content.length <= 100_000 && sourceLines.length <= 10_000
      ? highlightedLines(file.content, language)
      : null;
  return (
    <table
      className={`file-view-table${lineNumbers ? " has-line-numbers" : ""}`}
      aria-label={t("diff.fileContents")}
    >
      <tbody>
        {sourceLines.map((line, index) => (
          <tr key={index}>
            {lineNumbers && <td className="file-line-number">{index + 1}</td>}
            <td className="file-code-line">
              <code>
                {highlighted ? (
                  <span dangerouslySetInnerHTML={{ __html: highlighted[index] ?? "" }} />
                ) : (
                  line || " "
                )}
              </code>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
