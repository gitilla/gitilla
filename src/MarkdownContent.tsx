import { Fragment, memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  parseInline,
  parseMarkdown,
  type MarkdownBlock,
  type ParseInlineOptions,
} from "./markdown";
import { highlightCodeBlock } from "./syntax";
import { showToast } from "./Toasts";
import { useI18n } from "./i18n";
import "./MarkdownContent.css";

export type MarkdownImageContext = {
  baseUrl?: string;
  provider?: "github" | "gitlab" | "forgejo" | "bitbucket";
  instance?: string;
};

type FetchedImage = {
  dataUrl: string;
  mime: string;
};

const MAX_CLIENT_IMAGE_CACHE = 48;
const resolvedImageCache = new Map<string, string>();
const inflightImageCache = new Map<string, Promise<string>>();

function imageCacheKey(src: string, context?: MarkdownImageContext): string {
  return `${context?.provider ?? ""}|${context?.instance ?? ""}|${src}`;
}

function setBoundedImage(key: string, dataUrl: string) {
  resolvedImageCache.delete(key);
  resolvedImageCache.set(key, dataUrl);
  while (resolvedImageCache.size > MAX_CLIENT_IMAGE_CACHE) {
    const oldest = resolvedImageCache.keys().next().value;
    if (oldest === undefined) break;
    resolvedImageCache.delete(oldest);
  }
}

function loadMarkdownImage(src: string, context?: MarkdownImageContext): Promise<string> {
  if (!isTauri()) return Promise.resolve(src);
  const key = imageCacheKey(src, context);
  const cached = resolvedImageCache.get(key);
  if (cached) return Promise.resolve(cached);
  const inflight = inflightImageCache.get(key);
  if (inflight) return inflight;

  const request = invoke<FetchedImage>("fetch_issue_image", {
    url: src,
    provider: context?.provider ?? null,
    instance: context?.instance ?? null,
  })
    .then((result) => {
      setBoundedImage(key, result.dataUrl);
      return result.dataUrl;
    })
    .finally(() => {
      inflightImageCache.delete(key);
    });

  inflightImageCache.set(key, request);
  return request;
}

function ImageGlyph() {
  return (
    <svg
      className="md-image-glyph"
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
      <circle cx="9" cy="9" r="2" />
      <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
    </svg>
  );
}

function MarkdownImage({
  src,
  alt,
  width,
  href,
  imageContext,
}: {
  src: string;
  alt: string;
  width?: number;
  href?: string;
  imageContext?: MarkdownImageContext;
}) {
  const { t } = useI18n();
  const key = imageCacheKey(src, imageContext);
  const initialCached = !isTauri() ? src : (resolvedImageCache.get(key) ?? null);
  const [dataUrl, setDataUrl] = useState<string | null>(initialCached);
  const [failed, setFailed] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!isTauri()) {
      setDataUrl(src);
      setFailed(false);
      return;
    }
    const cached = resolvedImageCache.get(key);
    if (cached) {
      setDataUrl(cached);
      setFailed(false);
      return;
    }
    let active = true;
    setDataUrl(null);
    setFailed(false);
    void loadMarkdownImage(src, imageContext)
      .then((loaded) => {
        if (!active) return;
        setDataUrl(loaded);
      })
      .catch(() => {
        if (!active) return;
        setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [key, src, imageContext?.provider, imageContext?.instance]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (previewOpen && !dialog.open) {
      dialog.showModal();
    } else if (!previewOpen && dialog.open) {
      dialog.close();
    }
  }, [previewOpen]);

  const targetUrl = href || src;
  const label = alt.trim() || t("issues.image.defaultAlt");

  const openTarget = () => {
    void openUrl(targetUrl).catch(() =>
      showToast({ error: true, text: t("issues.error.openFailed") }),
    );
  };

  if (failed) {
    return (
      <a
        href={targetUrl}
        className="md-image-fallback"
        title={t("issues.image.openExternalHint", { url: targetUrl })}
        rel="noreferrer"
        onClick={(event) => {
          event.preventDefault();
          openTarget();
        }}
      >
        <ImageGlyph />
        <span>{label}</span>
      </a>
    );
  }

  if (!dataUrl) {
    return (
      <span className="md-image-loading" aria-busy="true">
        <ImageGlyph />
        <span>{t("issues.image.loading")}</span>
      </span>
    );
  }

  const imgStyle = width ? { maxWidth: `min(100%, ${width}px)` } : undefined;

  if (href) {
    return (
      <a
        href={href}
        className="md-image-link is-linked"
        title={href}
        rel="noreferrer"
        onClick={(event) => {
          event.preventDefault();
          openTarget();
        }}
      >
        <img
          src={dataUrl}
          alt={label}
          className="md-image"
          style={imgStyle}
          onError={() => setFailed(true)}
        />
      </a>
    );
  }

  return (
    <>
      <button
        type="button"
        className="md-image-button"
        title={t("issues.image.zoomHint")}
        aria-label={t("issues.image.zoomLabel", { alt: label })}
        onClick={() => setPreviewOpen(true)}
      >
        <img
          src={dataUrl}
          alt={label}
          className="md-image"
          style={imgStyle}
          onError={() => setFailed(true)}
        />
      </button>
      {previewOpen && (
        <dialog
          ref={dialogRef}
          className="md-image-lightbox"
          aria-label={label}
          onClose={() => setPreviewOpen(false)}
          onClick={(event) => {
            if (event.target === event.currentTarget) setPreviewOpen(false);
          }}
        >
          <div className="md-image-lightbox-bar">
            <span className="md-image-lightbox-title" title={label}>
              {label}
            </span>
            <div className="md-image-lightbox-actions">
              <button type="button" className="md-image-lightbox-btn" onClick={openTarget}>
                {t("issues.actions.openInBrowser")}
              </button>
              <button
                type="button"
                className="md-image-lightbox-btn"
                onClick={() => setPreviewOpen(false)}
              >
                {t("common.close")}
              </button>
            </div>
          </div>
          <div className="md-image-lightbox-stage">
            <img src={dataUrl} alt={label} className="md-image-lightbox-img" />
          </div>
        </dialog>
      )}
    </>
  );
}

function Inline({ text, imageContext }: { text: string; imageContext?: MarkdownImageContext }) {
  const { t } = useI18n();
  const inlineOptions = useMemo<ParseInlineOptions | undefined>(
    () =>
      imageContext
        ? {
            imageBaseUrl: imageContext.baseUrl,
            forgeProvider: imageContext.provider,
            forgeInstance: imageContext.instance,
          }
        : undefined,
    [imageContext?.baseUrl, imageContext?.provider, imageContext?.instance],
  );
  const tokens = useMemo(() => parseInline(text, inlineOptions), [text, inlineOptions]);
  return (
    <>
      {tokens.map((token, index) => {
        if (token.imageSrc) {
          return (
            <MarkdownImage
              key={index}
              src={token.imageSrc}
              alt={token.imageAlt ?? token.text}
              width={token.imageWidth}
              href={token.href}
              imageContext={imageContext}
            />
          );
        }
        let node: ReactNode = token.code ? <code>{token.text}</code> : token.text;
        if (token.bold) node = <strong>{node}</strong>;
        if (token.strike) node = <del>{node}</del>;
        if (token.italic) node = <em>{node}</em>;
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
                void openUrl(href).catch(() =>
                  showToast({ error: true, text: t("issues.error.openFailed") }),
                );
              }}
            >
              {node}
            </a>
          );
        }
        return <Fragment key={index}>{node}</Fragment>;
      })}
    </>
  );
}

function MarkdownBlocks({
  blocks,
  imageContext,
}: {
  blocks: MarkdownBlock[];
  imageContext?: MarkdownImageContext;
}) {
  return (
    <>
      {blocks.map((block, index) => {
        switch (block.kind) {
          case "heading":
            return block.level <= 2 ? (
              <h3 key={index}>
                <Inline text={block.text} imageContext={imageContext} />
              </h3>
            ) : (
              <h4 key={index}>
                <Inline text={block.text} imageContext={imageContext} />
              </h4>
            );
          case "blockquote":
            return (
              <blockquote key={index}>
                {block.blocks?.length ? (
                  <MarkdownBlocks blocks={block.blocks} imageContext={imageContext} />
                ) : (
                  <Inline text={block.text} imageContext={imageContext} />
                )}
              </blockquote>
            );
          case "details":
            return (
              <details key={index} className="md-details" open={block.open || undefined}>
                <summary className="md-details-summary">
                  <Inline text={block.summary} imageContext={imageContext} />
                </summary>
                <div className="md-details-body">
                  <MarkdownBlocks blocks={block.blocks} imageContext={imageContext} />
                </div>
              </details>
            );
          case "table":
            return (
              <div key={index} className="md-table-wrap">
                <table className="md-table">
                  {block.headers.length > 0 && (
                    <thead>
                      <tr>
                        {block.headers.map((cell, ci) => (
                          <th key={ci}>
                            <Inline text={cell} imageContext={imageContext} />
                          </th>
                        ))}
                      </tr>
                    </thead>
                  )}
                  <tbody>
                    {block.rows.map((row, ri) => (
                      <tr key={ri}>
                        {row.map((cell, ci) => (
                          <td key={ci}>
                            <Inline text={cell} imageContext={imageContext} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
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
                    <span>
                      <Inline text={item} imageContext={imageContext} />
                    </span>
                  </li>
                );
              }
              return (
                <li key={itemIndex}>
                  <Inline text={item} imageContext={imageContext} />
                </li>
              );
            });
            return block.ordered ? (
              <ol key={index}>{items}</ol>
            ) : (
              <ul key={index} className={hasTasks ? "md-task-list" : undefined}>
                {items}
              </ul>
            );
          }
          case "code": {
            const highlighted = highlightCodeBlock(block.text, block.language);
            return (
              <pre key={index} data-language={block.language}>
                {highlighted ? (
                  <code dangerouslySetInnerHTML={{ __html: highlighted }} />
                ) : (
                  <code>{block.text}</code>
                )}
              </pre>
            );
          }
          default:
            return block.lines ? (
              <p key={index}>
                {block.lines.map((line, lineIndex) => (
                  <Fragment key={lineIndex}>
                    {lineIndex > 0 && <br />}
                    <Inline text={line} imageContext={imageContext} />
                  </Fragment>
                ))}
              </p>
            ) : (
              <p key={index}>
                <Inline text={block.text} imageContext={imageContext} />
              </p>
            );
        }
      })}
    </>
  );
}

const MarkdownContent = memo(function MarkdownContent({
  source,
  breaks = true,
  className = "markdown-content",
  imageContext,
}: {
  source: string;
  breaks?: boolean;
  className?: string;
  imageContext?: MarkdownImageContext;
}) {
  const blocks = useMemo(() => (source ? parseMarkdown(source, { breaks }) : []), [source, breaks]);
  if (!blocks.length) return null;
  return (
    <div className={className}>
      <MarkdownBlocks blocks={blocks} imageContext={imageContext} />
    </div>
  );
});

export default MarkdownContent;
