import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { useLayoutValue } from "./LayoutPreferences";
import ResizeHandle from "./ResizeHandle";
import { nextItemIndex } from "./keyboard";
import { formatRelativeTime } from "./relativeTime";
import "./FileHistoryPanel.css";

export type FileRevision = {
  id: string;
  author: string;
  authorEmail: string;
  timestamp: number;
  subject: string;
  path: string;
  originalPath: string | null;
  deleted: boolean;
};
type FileHistory = { anchor: string | null; revisions: FileRevision[]; hasMore: boolean };
export type BlameLine = {
  commitId: string;
  author: string;
  timestamp: number;
  subject: string;
  line: number;
  content: string;
};
export type FileBlame = { lines: BlameLine[]; message: string | null };

export function BlameContent({
  blame,
  onCommit,
}: {
  blame: FileBlame;
  onCommit?: (id: string) => void;
}) {
  const { t, message, locale } = useI18n();
  if (blame.message)
    return (
      <p className="diff-message" role="status">
        {message(blame.message)}
      </p>
    );
  return (
    <table className="file-view-table blame-table" aria-label={t("diff.fileBlame")}>
      <thead>
        <tr>
          <th>{t("fileHistory.commitAuthor")}</th>
          <th>{t("fileHistory.line")}</th>
          <th>{t("diff.fileContents")}</th>
        </tr>
      </thead>
      <tbody>
        {blame.lines.map((line) => (
          <tr key={line.line}>
            <td className="blame-attribution">
              <button
                disabled={!onCommit}
                title={`${line.commitId}\n${line.author}\n${new Date(line.timestamp * 1000).toLocaleString(locale)}\n${line.subject}`}
                aria-label={t("fileHistory.openCommit", {
                  commit: line.commitId.slice(0, 7),
                  subject: line.subject,
                })}
                onClick={() => onCommit?.(line.commitId)}
              >
                <code>{line.commitId.slice(0, 7)}</code>
                <span>{line.author}</span>
              </button>
            </td>
            <td className="file-line-number">{line.line}</td>
            <td className="file-code-line">
              <code>{line.content || " "}</code>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function FileBlameView({
  repositoryPath,
  filePath,
  commitId,
  onCommit,
}: {
  repositoryPath: string;
  filePath: string;
  commitId: string;
  onCommit?: (id: string) => void;
}) {
  const { t, message } = useI18n();
  const [blame, setBlame] = useState<FileBlame | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setBlame(null);
    setError("");
    invoke<FileBlame>("repository_file_blame", { path: repositoryPath, filePath, commitId })
      .then((result) => {
        if (active) setBlame(result);
      })
      .catch((cause) => {
        if (active) setError(String(cause));
      });
    return () => {
      active = false;
    };
  }, [repositoryPath, filePath, commitId, retry]);
  return error ? (
    <div className="error diff-error" role="alert">
      <p>{message(error)}</p>
      <button onClick={() => setRetry((value) => value + 1)}>{t("common.retry")}</button>
    </div>
  ) : blame ? (
    <BlameContent blame={blame} onCommit={onCommit} />
  ) : (
    <p className="diff-message" role="status">
      {t("fileHistory.readingBlame")}
    </p>
  );
}

// Body of the History tab: DiffPanel keeps its tabs and file header above it, like Code and Preview.
export default function FileHistoryPanel({
  repositoryPath,
  filePath,
  commitId,
  onClose,
  renderRevision,
}: {
  repositoryPath: string;
  filePath: string;
  commitId?: string;
  onClose: () => void;
  renderRevision: (revision: FileRevision) => ReactNode;
}) {
  const { t, message, locale } = useI18n();
  const [history, setHistory] = useState<FileHistory | null>(null);
  const [selected, setSelected] = useState(0);
  const [listSize, setListSize] = useLayoutValue("fileHistorySize");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setHistory(null);
    setError("");
    setSelected(0);
    invoke<FileHistory>("repository_file_history", {
      path: repositoryPath,
      filePath,
      commitId: commitId ?? null,
    })
      .then((result) => {
        if (active) setHistory(result);
      })
      .catch((cause) => {
        if (active) setError(String(cause));
      });
    return () => {
      active = false;
    };
  }, [repositoryPath, filePath, commitId, retry]);
  const revision = history?.revisions[selected];
  return (
    <section
      className="file-history-panel"
      aria-label={t("fileHistory.titleAlt")}
      aria-busy={!history && !error}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        } else if (
          !event.metaKey &&
          !event.ctrlKey &&
          !event.altKey &&
          ["ArrowUp", "ArrowDown", "j", "k"].includes(event.key)
        )
          event.stopPropagation();
      }}
    >
      {error ? (
        <div className="error diff-error" role="alert">
          <p>{message(error)}</p>
          <button onClick={() => setRetry((value) => value + 1)}>{t("common.retry")}</button>
        </div>
      ) : !history ? (
        <p className="diff-message" role="status">
          {t("fileHistory.loading")}
        </p>
      ) : !revision ? (
        <p className="diff-message" role="status">
          {t("diff.noHistoryInReference")}
        </p>
      ) : (
        <div className="file-history-body">
          <nav
            style={{ width: `${listSize}%` }}
            className="file-history-revisions"
            aria-label={t("fileHistory.revisions")}
            onKeyDown={(event) => {
              if (
                event.metaKey ||
                event.ctrlKey ||
                event.altKey ||
                event.shiftKey ||
                !["ArrowUp", "ArrowDown", "Home", "End", "j", "k"].includes(event.key)
              )
                return;
              event.preventDefault();
              event.stopPropagation();
              const buttons = Array.from(
                event.currentTarget.querySelectorAll<HTMLButtonElement>("button"),
              );
              const focused = buttons.indexOf(document.activeElement as HTMLButtonElement);
              const index =
                event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? history.revisions.length - 1
                    : nextItemIndex(
                        focused < 0 ? selected : focused,
                        history.revisions.length,
                        event.key === "ArrowUp" || event.key === "k",
                      );
              setSelected(index);
              buttons[index]?.focus();
            }}
          >
            <header
              className="file-history-list-heading"
              title={`${history.anchor ? t("fileHistory.upToCommit", { commit: history.anchor }) : t("fileHistory.description")}${commitId ? "" : ` ${t("diff.localChangesNotIncluded")}`}`}
            >
              {t("fileHistory.revisionCount", { count: history.revisions.length })}
              {history.anchor && (
                <>
                  {" "}
                  · <code>{history.anchor.slice(0, 7)}</code>
                </>
              )}
            </header>
            <ol>
              {history.revisions.map((item, index) => (
                <li key={item.id}>
                  <button
                    aria-current={selected === index ? "true" : undefined}
                    onClick={() => setSelected(index)}
                    title={`${item.subject}\n${item.id}\n${item.path}\n${item.authorEmail}`}
                  >
                    <strong>{item.subject || t("commit.noMessage")}</strong>
                    <span>
                      <code>{item.id.slice(0, 7)}</code> · {item.author} ·{" "}
                      <time
                        dateTime={new Date(item.timestamp * 1000).toISOString()}
                        title={new Date(item.timestamp * 1000).toLocaleString(locale)}
                      >
                        {formatRelativeTime(item.timestamp * 1000, locale)}
                      </time>
                    </span>
                    {item.originalPath && (
                      <small>
                        {item.originalPath} → {item.path}
                      </small>
                    )}
                    {item.deleted && <small>{t("fileStatus.deleted")}</small>}
                  </button>
                </li>
              ))}
            </ol>
            {history.hasMore && <p role="status">{t("fileHistory.truncated")}</p>}
          </nav>
          <ResizeHandle
            className="file-history-resizer"
            label={t("fileHistory.resizeRevisionList")}
            orientation="vertical"
            value={listSize}
            min={20}
            max={45}
            onChange={setListSize}
          />
          <div className="file-history-viewer">{renderRevision(revision)}</div>
        </div>
      )}
    </section>
  );
}
