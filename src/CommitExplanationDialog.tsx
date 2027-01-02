import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import CopyButton from "./CopyButton";
import { defaultCommitExplanationPrompt, gitPreferences } from "./gitPreferences";
import { parseInline, parseMarkdown, type MarkdownBlock } from "./markdown";
import "./RepositoryDialogs.css";
import "./CommitExplanationDialog.css";

function Inline({ text }: { text: string }) {
  return (
    <>
      {parseInline(text).map((token, index) =>
        token.code ? (
          <code key={index}>{token.text}</code>
        ) : token.bold ? (
          <strong key={index}>{token.text}</strong>
        ) : token.italic ? (
          <em key={index}>{token.text}</em>
        ) : (
          <span key={index}>{token.text}</span>
        ),
      )}
    </>
  );
}

function Markdown({ blocks }: { blocks: MarkdownBlock[] }) {
  return (
    <>
      {blocks.map((block, index) => {
        switch (block.kind) {
          case "heading":
            return block.level <= 2 ? (
              <h3 key={index}>
                <Inline text={block.text} />
              </h3>
            ) : (
              <h4 key={index}>
                <Inline text={block.text} />
              </h4>
            );
          case "list": {
            const items = block.items.map((item, itemIndex) => (
              <li key={itemIndex}>
                <Inline text={item} />
              </li>
            ));
            return block.ordered ? <ol key={index}>{items}</ol> : <ul key={index}>{items}</ul>;
          }
          case "code":
            return (
              <pre key={index}>
                <code>{block.text}</code>
              </pre>
            );
          case "blockquote":
            return (
              <blockquote key={index}>
                {block.blocks?.length ? (
                  <Markdown blocks={block.blocks} />
                ) : (
                  <Inline text={block.text} />
                )}
              </blockquote>
            );
          case "details":
            return (
              <details key={index}>
                <summary>
                  <Inline text={block.summary} />
                </summary>
                <Markdown blocks={block.blocks} />
              </details>
            );
          case "table":
            return (
              <table key={index}>
                {block.headers.length > 0 && (
                  <thead>
                    <tr>
                      {block.headers.map((cell, ci) => (
                        <th key={ci}>
                          <Inline text={cell} />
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
                          <Inline text={cell} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            );
          case "hr":
            return <hr key={index} />;
          case "paragraph":
            return (
              <p key={index}>
                <Inline text={block.text} />
              </p>
            );
        }
      })}
    </>
  );
}

export type CommitExplanation = { text: string; cached: boolean };

export default function CommitExplanationDialog({
  repositoryPath,
  commitIds,
  onClose,
}: {
  repositoryPath: string;
  commitIds: string[];
  onClose: () => void;
}) {
  const { t, message } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [explanation, setExplanation] = useState("");
  const [cached, setCached] = useState(false);
  const [error, setError] = useState("");
  const [generating, setGenerating] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const run = useRef(0);
  const ids = commitIds.join(",");

  useEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement as HTMLElement | null;
    element.showModal();
    return () => {
      element.close();
      previous?.focus();
    };
  }, []);

  // A new selection starts over; a retry reaches the provider again. Closing the dialog
  // does not cancel: the tokens are already being spent, so the reply is kept in the
  // backend cache and reopening this commit is free.
  useEffect(() => {
    const id = ++run.current;
    setGenerating(true);
    setError("");
    setExplanation("");
    setCached(false);
    const preferences = gitPreferences();
    const instructions =
      preferences.commitExplanationPrompt.trim() || defaultCommitExplanationPrompt;
    const ai = {
      provider: preferences.aiProvider,
      model: preferences.aiModel,
      reasoning: preferences.aiReasoning,
    };
    invoke<CommitExplanation>("repository_explain_commits", {
      path: repositoryPath,
      commitIds,
      instructions,
      ai,
      refresh: attempt > 0,
    })
      .then((result) => {
        if (id === run.current) {
          setExplanation(result.text);
          setCached(result.cached);
        }
      })
      .catch((cause) => {
        if (id === run.current) setError(String(cause));
      })
      .finally(() => {
        if (id === run.current) setGenerating(false);
      });
    return () => {
      ++run.current;
    };
  }, [repositoryPath, ids, attempt]);

  const cancel = () => {
    // The pending promise must not report an error once this request is abandoned.
    ++run.current;
    void invoke("repository_cancel_commit_explanation", { path: repositoryPath }).catch(() => {});
    setGenerating(false);
  };
  // Closing never cancels: the backend finishes the call and keeps the reply in its
  // cache, so reopening the same commits shows it without another request.
  const close = () => {
    ++run.current;
    onClose();
  };
  const blocks = explanation ? parseMarkdown(explanation) : [];
  const short = commitIds.map((id) => id.slice(0, 7));

  return (
    <dialog
      ref={dialog}
      className="git-dialog commit-explanation-dialog"
      aria-labelledby={titleId}
      aria-busy={generating}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <header className="dialog-header">
        <span className="dialog-glyph">
          <Icon name="sparkles" size={14} />
        </span>
        <div>
          <h2 id={titleId}>{t("commitExplanation.title")}</h2>
          <p>
            {t("commitExplanation.commitCount", { count: commitIds.length })}{" "}
            <code>{short.join(" · ")}</code>
          </p>
        </div>
      </header>
      <div className="commit-explanation-body">
        {generating && (
          <p className="commit-explanation-status" role="status">
            <Icon name="sparkles" size={14} />
            {t("commitExplanation.generating")}
          </p>
        )}
        {error && (
          <div className="error" role="alert">
            <strong>{t("commitExplanation.error.failed")}</strong>
            <p>{message(error)}</p>
          </div>
        )}
        {!generating && !error && blocks.length > 0 && (
          <div className="commit-explanation-text">
            <Markdown blocks={blocks} />
          </div>
        )}
      </div>
      <footer>
        {cached && !generating && !error && (
          <span className="commit-explanation-cached">
            <Icon name="archive" size={12} />
            {t("commitExplanation.cached")}
          </span>
        )}
        <span className="dialog-spacer" />
        {explanation && !generating && (
          <CopyButton value={explanation} label={t("commitExplanation.copy")}>
            <Icon name="copy" size={12} />
            <span>{t("commitExplanation.copy")}</span>
          </CopyButton>
        )}
        {!generating &&
          (error ? (
            <button type="button" onClick={() => setAttempt((value) => value + 1)}>
              <Icon name="refresh-cw" size={12} />
              {t("common.retry")}
            </button>
          ) : (
            <button type="button" onClick={() => setAttempt((value) => value + 1)}>
              <Icon name="refresh-cw" size={12} />
              {t("commitExplanation.regenerate")}
            </button>
          ))}
        {generating && (
          <button
            type="button"
            onClick={() => {
              cancel();
              close();
            }}
          >
            {t("common.cancel")}
          </button>
        )}
        <button type="button" className={generating ? undefined : "primary"} onClick={close}>
          {t("common.close")}
        </button>
      </footer>
    </dialog>
  );
}
