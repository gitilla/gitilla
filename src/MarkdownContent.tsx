import { Fragment, memo, useMemo } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { parseInline, parseMarkdown } from "./markdown";
import { highlightCodeBlock } from "./syntax";
import { showToast } from "./Toasts";
import { useI18n } from "./i18n";
import "./MarkdownContent.css";

function Inline({ text }: { text: string }) {
  const { t } = useI18n();
  const tokens = useMemo(() => parseInline(text), [text]);
  return (
    <>
      {tokens.map((token, index) => {
        if (token.code) return <code key={index}>{token.text}</code>;
        if (token.href) {
          const href = token.href;
          return (
            <a
              key={index}
              href={href}
              className="md-link"
              title={href}
              rel="noreferrer"
              onClick={(event) => {
                event.preventDefault();
                void openUrl(href).catch(() => showToast({ error: true, text: t("issues.error.openFailed") }));
              }}
            >
              {token.text}
            </a>
          );
        }
        if (token.bold) return <strong key={index}>{token.text}</strong>;
        if (token.strike) return <del key={index}>{token.text}</del>;
        if (token.italic) return <em key={index}>{token.text}</em>;
        return <span key={index}>{token.text}</span>;
      })}
    </>
  );
}

const MarkdownContent = memo(function MarkdownContent({
  source,
  breaks = true,
  className = "markdown-content",
}: {
  source: string;
  breaks?: boolean;
  className?: string;
}) {
  const blocks = useMemo(() => (source ? parseMarkdown(source, { breaks }) : []), [source, breaks]);
  if (!blocks.length) return null;
  return (
    <div className={className}>
      {blocks.map((block, index) => {
        switch (block.kind) {
          case "heading":
            return block.level <= 2
              ? <h3 key={index}><Inline text={block.text} /></h3>
              : <h4 key={index}><Inline text={block.text} /></h4>;
          case "blockquote":
            return <blockquote key={index}><Inline text={block.text} /></blockquote>;
          case "hr":
            return <hr key={index} />;
          case "list": {
            const hasTasks = !!block.checks;
            const items = block.items.map((item, itemIndex) => {
              const check = block.checks?.[itemIndex];
              if (typeof check === "boolean") {
                return (
                  <li key={itemIndex} className="md-task-item">
                    <span className={`md-task-box${check ? " is-checked" : ""}`} aria-hidden="true">
                      {check ? "✓" : ""}
                    </span>
                    <span><Inline text={item} /></span>
                  </li>
                );
              }
              return <li key={itemIndex}><Inline text={item} /></li>;
            });
            return block.ordered
              ? <ol key={index}>{items}</ol>
              : <ul key={index} className={hasTasks ? "md-task-list" : undefined}>{items}</ul>;
          }
          case "code": {
            const highlighted = highlightCodeBlock(block.text, block.language);
            return (
              <pre key={index} data-language={block.language}>
                {highlighted ? <code dangerouslySetInnerHTML={{ __html: highlighted }} /> : <code>{block.text}</code>}
              </pre>
            );
          }
          default:
            return block.lines ? (
              <p key={index}>
                {block.lines.map((line, lineIndex) => (
                  <Fragment key={lineIndex}>
                    {lineIndex > 0 && <br />}
                    <Inline text={line} />
                  </Fragment>
                ))}
              </p>
            ) : (
              <p key={index}><Inline text={block.text} /></p>
            );
        }
      })}
    </div>
  );
});

export default MarkdownContent;
