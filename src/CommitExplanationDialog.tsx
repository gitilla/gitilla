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
  return <>{parseInline(text).map((token, index) => token.code ? <code key={index}>{token.text}</code> : token.bold ? <strong key={index}>{token.text}</strong> : token.italic ? <em key={index}>{token.text}</em> : <span key={index}>{token.text}</span>)}</>;
}

function Markdown({ blocks }: { blocks: MarkdownBlock[] }) {
  return <>{blocks.map((block, index) => {
    switch (block.kind) {
      case "heading": return block.level <= 2 ? <h3 key={index}><Inline text={block.text} /></h3> : <h4 key={index}><Inline text={block.text} /></h4>;
      case "list": {
        const items = block.items.map((item, itemIndex) => <li key={itemIndex}><Inline text={item} /></li>);
        return block.ordered ? <ol key={index}>{items}</ol> : <ul key={index}>{items}</ul>;
      }
      case "code": return <pre key={index}><code>{block.text}</code></pre>;
      default: return <p key={index}><Inline text={block.text} /></p>;
    }
  })}</>;
}

export default function CommitExplanationDialog({ repositoryPath, commitIds, onClose }: { repositoryPath: string; commitIds: string[]; onClose: () => void }) {
  const { t, message } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [explanation, setExplanation] = useState("");
  const [error, setError] = useState("");
  const [generating, setGenerating] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const run = useRef(0);
  const running = useRef(false);
  const ids = commitIds.join(",");

  useEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement as HTMLElement | null;
    element.showModal();
    return () => { element.close(); previous?.focus(); };
  }, []);

  // A new selection or a retry starts over; leaving the dialog stops the request.
  useEffect(() => {
    const id = ++run.current;
    running.current = true;
    setGenerating(true); setError(""); setExplanation("");
    const preferences = gitPreferences();
    const instructions = preferences.commitExplanationPrompt.trim() || defaultCommitExplanationPrompt;
    const ai = { provider: preferences.aiProvider, model: preferences.aiModel, reasoning: preferences.aiReasoning };
    invoke<string>("repository_explain_commits", { path: repositoryPath, commitIds, instructions, ai })
      .then((result) => { if (id === run.current) setExplanation(result); })
      .catch((cause) => { if (id === run.current) setError(String(cause)); })
      .finally(() => { if (id === run.current) { running.current = false; setGenerating(false); } });
    return () => {
      ++run.current;
      if (running.current) { running.current = false; void invoke("repository_cancel_commit_explanation", { path: repositoryPath }).catch(() => {}); }
    };
  }, [repositoryPath, ids, attempt]);

  const close = () => {
    if (running.current) { running.current = false; void invoke("repository_cancel_commit_explanation", { path: repositoryPath }).catch(() => {}); }
    onClose();
  };
  const blocks = explanation ? parseMarkdown(explanation) : [];
  const short = commitIds.map((id) => id.slice(0, 7));

  return <dialog ref={dialog} className="git-dialog commit-explanation-dialog" aria-labelledby={titleId} aria-busy={generating} onCancel={(event) => { event.preventDefault(); close(); }} onKeyDown={(event) => event.stopPropagation()}>
    <header className="dialog-header"><span className="dialog-glyph"><Icon name="sparkles" size={14} /></span><div>
      <h2 id={titleId}>{t("commitExplanation.title")}</h2>
      <p>{commitIds.length === 1 ? t("commitExplanation.oneCommit") : t("commitExplanation.manyCommits", { count: commitIds.length })} <code>{short.join(" · ")}</code></p>
    </div></header>
    <div className="commit-explanation-body">
      {generating && <p className="commit-explanation-status" role="status"><Icon name="sparkles" size={14} />{t("commitExplanation.generating")}</p>}
      {error && <div className="error" role="alert"><strong>{t("commitExplanation.error.failed")}</strong><p>{message(error)}</p></div>}
      {!generating && !error && blocks.length > 0 && <div className="commit-explanation-text"><Markdown blocks={blocks} /></div>}
    </div>
    <footer>
      <span className="dialog-spacer" />
      {explanation && !generating && <CopyButton value={explanation} label={t("commitExplanation.copy")}><Icon name="copy" size={12} /><span>{t("commitExplanation.copy")}</span></CopyButton>}
      {!generating && (error
        ? <button type="button" onClick={() => setAttempt((value) => value + 1)}><Icon name="refresh-cw" size={12} />{t("common.retry")}</button>
        : <button type="button" onClick={() => setAttempt((value) => value + 1)}><Icon name="refresh-cw" size={12} />{t("commitExplanation.regenerate")}</button>)}
      <button type="button" className={generating ? undefined : "primary"} onClick={close}>{generating ? t("common.cancel") : t("common.close")}</button>
    </footer>
  </dialog>;
}
