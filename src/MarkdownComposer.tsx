import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useI18n } from "./i18n";
import MarkdownContent, { type MarkdownImageContext } from "./MarkdownContent";
import {
  applyCode,
  applyLinePrefix,
  applyLink,
  applyWrap,
  insertSnippet,
  type TextEditResult,
} from "./markdownEditor";
import "./MarkdownComposer.css";

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const modKey = isMac ? "⌘" : "Ctrl+";

export type ComposerMention = {
  username: string;
  name?: string | null;
};

export type ComposerReference = {
  ref: string;
  title: string;
};

export type ComposerSavedReply = {
  label: string;
  body: string;
};

type PopoverKind = "mention" | "reference" | "reply" | null;

function ToolbarSvg({ kind }: { kind: string }) {
  switch (kind) {
    case "heading":
      return (
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M6 4v16" />
          <path d="M18 4v16" />
          <path d="M6 12h12" />
        </svg>
      );
    case "bold":
      return (
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.3"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M6 4h8a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z" />
          <path d="M6 12h9a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z" />
        </svg>
      );
    case "italic":
      return (
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <line x1="19" y1="4" x2="10" y2="4" />
          <line x1="14" y1="20" x2="5" y2="20" />
          <line x1="15" y1="4" x2="9" y2="20" />
        </svg>
      );
    case "quote":
      return (
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <line x1="4" y1="6" x2="4" y2="18" />
          <line x1="9" y1="7" x2="20" y2="7" />
          <line x1="9" y1="12" x2="18" y2="12" />
          <line x1="9" y1="17" x2="15" y2="17" />
        </svg>
      );
    case "code":
      return (
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <polyline points="16 18 22 12 16 6" />
          <polyline points="8 6 2 12 8 18" />
        </svg>
      );
    case "link":
      return (
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
          <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
        </svg>
      );
    case "numbered":
      return (
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <line x1="10" y1="6" x2="21" y2="6" />
          <line x1="10" y1="12" x2="21" y2="12" />
          <line x1="10" y1="18" x2="21" y2="18" />
          <path d="M4 6h1v4" />
          <path d="M4 10h2" />
          <path d="M6 18H4c0-1 2-2 2-3s-1-1.5-2-1" />
        </svg>
      );
    case "bullet":
      return (
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <line x1="9" y1="6" x2="20" y2="6" />
          <line x1="9" y1="12" x2="20" y2="12" />
          <line x1="9" y1="18" x2="20" y2="18" />
          <circle cx="4.5" cy="6" r="1" fill="currentColor" />
          <circle cx="4.5" cy="12" r="1" fill="currentColor" />
          <circle cx="4.5" cy="18" r="1" fill="currentColor" />
        </svg>
      );
    case "task":
      return (
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="3" y="4" width="6" height="6" rx="1" />
          <path d="m4.5 7 1 1 2-2" />
          <rect x="3" y="14" width="6" height="6" rx="1" />
          <line x1="13" y1="7" x2="21" y2="7" />
          <line x1="13" y1="17" x2="21" y2="17" />
        </svg>
      );
    case "attach":
      return (
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
        </svg>
      );
    case "mention":
      return (
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="4" />
          <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" />
        </svg>
      );
    case "reference":
      return (
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h9" />
          <path d="M16 3h5v5" />
          <path d="m14 10 7-7" />
        </svg>
      );
    case "reply":
      return (
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <polyline points="9 14 4 9 9 4" />
          <path d="M20 20v-7a4 4 0 0 0-4-4H4" />
        </svg>
      );
    case "markdown":
      return (
        <svg width="16" height="12" viewBox="0 0 208 128" fill="currentColor" aria-hidden="true">
          <rect
            x="5"
            y="5"
            width="198"
            height="118"
            rx="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="12"
          />
          <path d="M30 98V30h20l20 25 20-25h20v68H90V59L70 84 50 59v39zm125 0l-30-33h20V30h20v35h20z" />
        </svg>
      );
    case "image":
      return (
        <svg
          width="14"
          height="14"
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
    default:
      return null;
  }
}

export default function MarkdownComposer({
  scopeKey = "",
  value,
  onChange,
  onSubmit,
  onCancel,
  submitLabel,
  submittingLabel,
  retryLabel,
  placeholder,
  ariaLabel,
  busy = false,
  autoFocus = false,
  compact = false,
  draftSaved = false,
  errorText = null,
  errorReason = null,
  imageContext,
  mentions = [],
  references = [],
  savedReplies = [],
  canUploadFiles = false,
  uploadDisabledReason,
  onUploadFiles,
}: {
  scopeKey?: string;
  value: string;
  onChange: (next: string) => void;
  onSubmit: () => void;
  onCancel?: () => void;
  submitLabel: string;
  submittingLabel: string;
  retryLabel: string;
  placeholder: string;
  ariaLabel: string;
  busy?: boolean;
  autoFocus?: boolean;
  compact?: boolean;
  draftSaved?: boolean;
  errorText?: string | null;
  errorReason?: string | null;
  imageContext?: MarkdownImageContext;
  mentions?: ComposerMention[];
  references?: ComposerReference[];
  savedReplies?: ComposerSavedReply[];
  canUploadFiles?: boolean;
  uploadDisabledReason?: string;
  onUploadFiles?: (files: File[]) => Promise<string[]>;
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState<"write" | "preview">("write");
  const [popover, setPopover] = useState<PopoverKind>(null);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const latestValueRef = useRef(value);
  latestValueRef.current = value;
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;

  useEffect(() => {
    setTab("write");
    setPopover(null);
    setDragOver(false);
  }, [scopeKey]);

  useEffect(() => {
    if (!popover) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setPopover(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setPopover(null);
        textareaRef.current?.focus();
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [popover]);

  const applyEdit = (fn: (text: string, start: number, end: number) => TextEditResult) => {
    if (busy || uploading) return;
    if (tab !== "write") setTab("write");
    const current = latestValueRef.current;
    const el = textareaRef.current;
    const start = el ? el.selectionStart : current.length;
    const end = el ? el.selectionEnd : current.length;
    const result = fn(current, start, end);
    latestValueRef.current = result.value;
    onChange(result.value);
    requestAnimationFrame(() => {
      const target = textareaRef.current;
      if (!target) return;
      target.focus();
      target.setSelectionRange(result.selectionStart, result.selectionEnd);
    });
  };

  const handleFiles = async (fileList: FileList | File[] | null | undefined) => {
    if (!fileList || !canUploadFiles || !onUploadFiles || busy || uploading) return;
    const files = Array.from(fileList).filter((f) => f.size > 0);
    if (!files.length) return;
    const startScope = scopeKeyRef.current;
    setUploading(true);
    try {
      const snippets = await onUploadFiles(files);
      if (snippets.length && scopeKeyRef.current === startScope) {
        const current = latestValueRef.current;
        const el = textareaRef.current;
        const start = el ? el.selectionStart : current.length;
        const end = el ? el.selectionEnd : current.length;
        const result = insertSnippet(current, start, end, snippets.join("\n"), { block: true });
        latestValueRef.current = result.value;
        onChange(result.value);
        requestAnimationFrame(() => {
          const target = textareaRef.current;
          if (!target) return;
          target.focus();
          target.setSelectionRange(result.selectionStart, result.selectionEnd);
        });
      }
    } finally {
      setUploading(false);
    }
  };

  const handlePaste = (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    if (!canUploadFiles || !onUploadFiles) return;
    const files: File[] = [];
    for (const item of Array.from(event.clipboardData?.items ?? [])) {
      if (item.kind === "file") {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length) {
      event.preventDefault();
      void handleFiles(files);
    }
  };

  const handleDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!canUploadFiles || !onUploadFiles) return;
    if (event.dataTransfer?.types?.includes("Files")) {
      event.preventDefault();
      setDragOver(true);
    }
  };

  const handleDragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
    if (rootRef.current && !rootRef.current.contains(event.relatedTarget as Node)) {
      setDragOver(false);
    }
  };

  const handleDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    setDragOver(false);
    if (!canUploadFiles || !onUploadFiles) return;
    const files = event.dataTransfer?.files;
    if (files && files.length > 0) {
      event.preventDefault();
      void handleFiles(files);
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    const primaryMod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (!primaryMod || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === "enter") {
      event.preventDefault();
      if (!busy && !uploading && value.trim()) onSubmit();
      return;
    }
    if (key === "b") {
      event.preventDefault();
      applyEdit((text, s, e) => applyWrap(text, s, e, "**", "**", "bold"));
    } else if (key === "i") {
      event.preventDefault();
      applyEdit((text, s, e) => applyWrap(text, s, e, "*", "*", "italic"));
    } else if (key === "e") {
      event.preventDefault();
      applyEdit(applyCode);
    } else if (key === "k") {
      event.preventDefault();
      applyEdit(applyLink);
    }
  };

  const controlsDisabled = busy || uploading || tab !== "write";
  const attachTitle = canUploadFiles
    ? t("pullRequests.composer.attachHint")
    : (uploadDisabledReason ?? t("pullRequests.composer.attachUnsupported"));

  return (
    <div
      ref={rootRef}
      className={`md-composer${compact ? " is-compact" : ""}${dragOver ? " is-drag-over" : ""}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="md-composer-bar">
        <div className="md-composer-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "write"}
            className="md-composer-tab"
            onClick={() => setTab("write")}
          >
            {t("pullRequests.composer.write")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "preview"}
            className="md-composer-tab"
            onClick={() => {
              setPopover(null);
              setTab("preview");
            }}
          >
            {t("pullRequests.composer.preview")}
          </button>
        </div>

        <div
          className="md-composer-toolbar"
          role="toolbar"
          aria-label={t("pullRequests.composer.toolbarLabel")}
        >
          <button
            type="button"
            className="md-tool-btn"
            disabled={controlsDisabled}
            aria-label={t("pullRequests.composer.tool.heading")}
            title={t("pullRequests.composer.tool.heading")}
            onClick={() => applyEdit((text, s, e) => applyLinePrefix(text, s, e, "heading"))}
          >
            <ToolbarSvg kind="heading" />
          </button>
          <button
            type="button"
            className="md-tool-btn"
            disabled={controlsDisabled}
            aria-label={t("pullRequests.composer.tool.bold")}
            title={`${t("pullRequests.composer.tool.bold")} (${modKey}B)`}
            onClick={() => applyEdit((text, s, e) => applyWrap(text, s, e, "**", "**", "bold"))}
          >
            <ToolbarSvg kind="bold" />
          </button>
          <button
            type="button"
            className="md-tool-btn"
            disabled={controlsDisabled}
            aria-label={t("pullRequests.composer.tool.italic")}
            title={`${t("pullRequests.composer.tool.italic")} (${modKey}I)`}
            onClick={() => applyEdit((text, s, e) => applyWrap(text, s, e, "*", "*", "italic"))}
          >
            <ToolbarSvg kind="italic" />
          </button>
          <button
            type="button"
            className="md-tool-btn"
            disabled={controlsDisabled}
            aria-label={t("pullRequests.composer.tool.quote")}
            title={t("pullRequests.composer.tool.quote")}
            onClick={() => applyEdit((text, s, e) => applyLinePrefix(text, s, e, "quote"))}
          >
            <ToolbarSvg kind="quote" />
          </button>
          <button
            type="button"
            className="md-tool-btn"
            disabled={controlsDisabled}
            aria-label={t("pullRequests.composer.tool.code")}
            title={`${t("pullRequests.composer.tool.code")} (${modKey}E)`}
            onClick={() => applyEdit(applyCode)}
          >
            <ToolbarSvg kind="code" />
          </button>
          <button
            type="button"
            className="md-tool-btn"
            disabled={controlsDisabled}
            aria-label={t("pullRequests.composer.tool.link")}
            title={`${t("pullRequests.composer.tool.link")} (${modKey}K)`}
            onClick={() => applyEdit(applyLink)}
          >
            <ToolbarSvg kind="link" />
          </button>

          <span className="md-composer-sep" aria-hidden="true" />

          <button
            type="button"
            className="md-tool-btn"
            disabled={controlsDisabled}
            aria-label={t("pullRequests.composer.tool.numberedList")}
            title={t("pullRequests.composer.tool.numberedList")}
            onClick={() => applyEdit((text, s, e) => applyLinePrefix(text, s, e, "numbered"))}
          >
            <ToolbarSvg kind="numbered" />
          </button>
          <button
            type="button"
            className="md-tool-btn"
            disabled={controlsDisabled}
            aria-label={t("pullRequests.composer.tool.bulletList")}
            title={t("pullRequests.composer.tool.bulletList")}
            onClick={() => applyEdit((text, s, e) => applyLinePrefix(text, s, e, "bullet"))}
          >
            <ToolbarSvg kind="bullet" />
          </button>
          <button
            type="button"
            className="md-tool-btn"
            disabled={controlsDisabled}
            aria-label={t("pullRequests.composer.tool.taskList")}
            title={t("pullRequests.composer.tool.taskList")}
            onClick={() => applyEdit((text, s, e) => applyLinePrefix(text, s, e, "task"))}
          >
            <ToolbarSvg kind="task" />
          </button>

          <span className="md-composer-sep" aria-hidden="true" />

          <button
            type="button"
            className="md-tool-btn"
            disabled={controlsDisabled || !canUploadFiles}
            aria-label={t("pullRequests.composer.tool.attach")}
            title={attachTitle}
            onClick={() => fileInputRef.current?.click()}
          >
            <ToolbarSvg kind="attach" />
          </button>

          <span className="md-composer-popover-anchor">
            <button
              type="button"
              className="md-tool-btn"
              disabled={controlsDisabled}
              aria-expanded={popover === "mention"}
              aria-label={t("pullRequests.composer.tool.mention")}
              title={t("pullRequests.composer.tool.mention")}
              onClick={() => setPopover((p) => (p === "mention" ? null : "mention"))}
            >
              <ToolbarSvg kind="mention" />
            </button>
            {popover === "mention" && (
              <div className="md-composer-popover" role="menu">
                <div className="md-composer-popover-title">
                  {t("pullRequests.composer.tool.mention")}
                </div>
                {mentions.length === 0 ? (
                  <p className="md-composer-popover-empty">
                    {t("pullRequests.composer.noParticipants")}
                  </p>
                ) : (
                  mentions.map((user) => (
                    <button
                      key={user.username}
                      type="button"
                      role="menuitem"
                      className="md-composer-popover-item"
                      onClick={() => {
                        setPopover(null);
                        applyEdit((text, s, e) => insertSnippet(text, s, e, `@${user.username} `));
                      }}
                    >
                      <strong>@{user.username}</strong>
                      {user.name && user.name !== user.username && (
                        <span className="md-composer-popover-sub">{user.name}</span>
                      )}
                    </button>
                  ))
                )}
              </div>
            )}
          </span>

          <span className="md-composer-popover-anchor">
            <button
              type="button"
              className="md-tool-btn"
              disabled={controlsDisabled}
              aria-expanded={popover === "reference"}
              aria-label={t("pullRequests.composer.tool.reference")}
              title={t("pullRequests.composer.tool.reference")}
              onClick={() => setPopover((p) => (p === "reference" ? null : "reference"))}
            >
              <ToolbarSvg kind="reference" />
            </button>
            {popover === "reference" && (
              <div className="md-composer-popover" role="menu">
                <div className="md-composer-popover-title">
                  {t("pullRequests.composer.tool.reference")}
                </div>
                {references.length === 0 ? (
                  <p className="md-composer-popover-empty">
                    {t("pullRequests.composer.noReferences")}
                  </p>
                ) : (
                  references.slice(0, 12).map((item) => (
                    <button
                      key={item.ref}
                      type="button"
                      role="menuitem"
                      className="md-composer-popover-item"
                      onClick={() => {
                        setPopover(null);
                        applyEdit((text, s, e) => insertSnippet(text, s, e, `${item.ref} `));
                      }}
                    >
                      <span className="md-composer-popover-sub">{item.ref}</span>
                      <span className="md-composer-popover-label">{item.title}</span>
                    </button>
                  ))
                )}
              </div>
            )}
          </span>

          {savedReplies.length > 0 && (
            <span className="md-composer-popover-anchor">
              <button
                type="button"
                className="md-tool-btn"
                disabled={controlsDisabled}
                aria-expanded={popover === "reply"}
                aria-label={t("pullRequests.composer.tool.savedReplies")}
                title={t("pullRequests.composer.tool.savedReplies")}
                onClick={() => setPopover((p) => (p === "reply" ? null : "reply"))}
              >
                <ToolbarSvg kind="reply" />
              </button>
              {popover === "reply" && (
                <div className="md-composer-popover" role="menu">
                  <div className="md-composer-popover-title">
                    {t("pullRequests.composer.tool.savedReplies")}
                  </div>
                  {savedReplies.map((reply) => (
                    <button
                      key={reply.label}
                      type="button"
                      role="menuitem"
                      className="md-composer-popover-item"
                      onClick={() => {
                        setPopover(null);
                        applyEdit((text, s, e) => insertSnippet(text, s, e, reply.body));
                      }}
                    >
                      <span>{reply.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </span>
          )}
        </div>
      </div>

      <div className="md-composer-body">
        {tab === "write" ? (
          <textarea
            ref={textareaRef}
            className="md-composer-textarea"
            value={value}
            disabled={busy || uploading}
            autoFocus={autoFocus}
            placeholder={placeholder}
            aria-label={ariaLabel}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
          />
        ) : (
          <div className="md-composer-preview">
            {value.trim() ? (
              <MarkdownContent source={value} imageContext={imageContext} />
            ) : (
              <p className="pr-body-empty">{t("pullRequests.composer.nothingToPreview")}</p>
            )}
          </div>
        )}
      </div>

      {errorText && (
        <div className="md-composer-error" role="alert">
          <div className="md-composer-error-text">
            <strong>{errorText}</strong>
            <span>{t("pullRequests.composer.draftKept")}</span>
            {errorReason && <pre>{errorReason}</pre>}
          </div>
        </div>
      )}

      <div className="md-composer-foot">
        <div className="md-composer-hints">
          <span className="md-composer-hint-item">
            <ToolbarSvg kind="markdown" />
            <span>{t("pullRequests.composer.markdownSupported")}</span>
          </span>
          <span className="md-composer-hint-sep" aria-hidden="true" />
          <button
            type="button"
            className="md-composer-attach-trigger"
            disabled={busy || uploading || !canUploadFiles}
            title={attachTitle}
            onClick={() => fileInputRef.current?.click()}
          >
            <ToolbarSvg kind="image" />
            <span>
              {uploading
                ? t("pullRequests.composer.uploading")
                : t("pullRequests.composer.attachFiles")}
            </span>
          </button>
          {draftSaved && (
            <span className="md-composer-draft-pill">{t("pullRequests.composer.draftSaved")}</span>
          )}
        </div>

        <div className="md-composer-actions">
          {onCancel && (
            <button
              type="button"
              className="md-composer-cancel"
              disabled={busy || uploading}
              onClick={onCancel}
            >
              {t("common.cancel")}
            </button>
          )}
          <button
            type="button"
            className="primary md-composer-submit"
            disabled={busy || uploading || !value.trim()}
            title={t("pullRequests.composer.shortcutHint", { shortcut: `${modKey}↵` })}
            onClick={onSubmit}
          >
            {busy ? submittingLabel : errorText ? retryLabel : submitLabel}
          </button>
        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="md-composer-file-input"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          void handleFiles(event.target.files);
          event.target.value = "";
        }}
      />
    </div>
  );
}
