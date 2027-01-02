import { useI18n } from "./i18n";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./CommitForm.css";
import { isMac, modifierKey } from "./keyboard";
import { Icon, WipButton } from "./WorkspaceControls";
import { invoke } from "@tauri-apps/api/core";
import type { CommitDetails } from "./CommitDetailsPanel";
import { LayoutDetails, useLayoutSection } from "./LayoutPreferences";
import { defaultCommitMessagePrompt, gitPreferences, useGitPreferences } from "./gitPreferences";
import CommitComposerDialog, {
  type ComposedCommit,
  type ComposeResult,
} from "./CommitComposerDialog";
import { insertIssueReference } from "./issues";

const AI_MENU_WIDTH = 268;
const AI_MENU_GAP = 6;
const AI_MENU_MARGIN = 8;

export function aiMenuPosition(
  anchor: Pick<DOMRect, "left" | "right" | "top" | "bottom">,
  viewport: { width: number; height: number },
  container?: Pick<DOMRect, "left" | "right"> | null,
): { left: number; top?: number; bottom?: number } {
  const width = Math.min(AI_MENU_WIDTH, viewport.width - AI_MENU_MARGIN * 2);
  const maxRight = Math.min(
    container ? container.right : viewport.width,
    viewport.width - AI_MENU_MARGIN,
  );
  const minLeft = Math.max(AI_MENU_MARGIN, container ? container.left : AI_MENU_MARGIN);
  let left: number;
  if (anchor.left + width <= maxRight) left = anchor.left;
  else if (anchor.right - width >= minLeft) left = anchor.right - width;
  else left = anchor.left;
  left = Math.max(AI_MENU_MARGIN, Math.min(left, viewport.width - width - AI_MENU_MARGIN));
  const spaceAbove = anchor.top - AI_MENU_GAP - AI_MENU_MARGIN;
  const spaceBelow = viewport.height - anchor.bottom - AI_MENU_GAP - AI_MENU_MARGIN;
  return spaceAbove >= 160 || spaceAbove >= spaceBelow
    ? { left, bottom: viewport.height - anchor.top + AI_MENU_GAP }
    : { left, top: anchor.bottom + AI_MENU_GAP };
}

export default function CommitForm({
  staged,
  unstaged = 0,
  conflicts,
  pending,
  loading,
  onCommit,
  onCompose,
  branch,
  repositoryPath,
  head,
  onMessageChange,
  pendingIssueRef,
  onIssueRefConsumed,
}: {
  onMessageChange?: (summary: string) => void;
  pendingIssueRef?: { id: number; number: number } | null;
  onIssueRefConsumed?: () => void;
  onCompose: (
    commits: ComposedCommit[],
    expectedHead: string | null,
    skipHooks: boolean,
  ) => Promise<ComposeResult>;
  repositoryPath: string;
  head: string | null;
  branch: string;
  staged: number;
  unstaged?: number;
  conflicts: number;
  pending: boolean;
  loading: boolean;
  onCommit: (
    summary: string,
    description: string,
    amendHead: string | null,
    stageAll: boolean,
    skipHooks: boolean,
  ) => Promise<void>;
}) {
  const { t, message } = useI18n();
  const [summary, setSummary] = useState("");
  const [description, setDescription] = useState("");
  const [descriptionOpen, setDescriptionOpen] = useLayoutSection("commit:description", false);
  const [error, setError] = useState("");
  const [amendHead, setAmendHead] = useState<string | null>(null);
  const [loadingMessage, setLoadingMessage] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState("");
  const [composing, setComposing] = useState(false);
  const [aiMenu, setAiMenu] = useState<{ left: number; top?: number; bottom?: number } | null>(
    null,
  );
  const aiMenuRef = useRef<HTMLDivElement>(null);
  const aiMenuPopover = useRef<HTMLDivElement>(null);
  const aiMenuButton = useRef<HTMLButtonElement>(null);
  const generation = useRef(0);
  // Starts from the Settings default and can be changed for the next commit only.
  const { skipHooks: skipHooksByDefault } = useGitPreferences();
  const [skipHooks, setSkipHooks] = useState(skipHooksByDefault);
  useEffect(() => setSkipHooks(skipHooksByDefault), [skipHooksByDefault]);
  const draft = useRef<{ summary: string; description: string; descriptionOpen: boolean } | null>(
    null,
  );
  const request = useRef(0);
  const formId = useId();
  const form = useRef<HTMLFormElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLTextAreaElement>(null);
  const submitting = useRef(false);
  const length = Array.from(summary).length;
  const remaining = 72 - length;
  const reason = pending
    ? t("commitForm.creating")
    : generating
      ? t("commitForm.generatingMessage")
      : loading || loadingMessage
        ? t("commitForm.waitForRefresh")
        : amendHead && amendHead !== head
          ? t("commitForm.error.headChanged")
          : conflicts
            ? t("commitForm.resolveConflictsFirst")
            : !staged && !amendHead && !unstaged
              ? t("commitForm.stageFilesFirst")
              : !summary.trim()
                ? t("commitForm.enterSummary")
                : "";
  const stageAll = !staged && unstaged > 0 && !amendHead;
  useEffect(
    () => () => {
      ++request.current;
    },
    [],
  );
  // Reports the summary being typed (not the one loaded to amend), so a new stash can reuse it.
  useEffect(() => {
    onMessageChange?.(amendHead ? "" : summary);
  }, [summary, amendHead, onMessageChange]);
  useEffect(() => () => onMessageChange?.(""), [onMessageChange]);
  // Inserts an issue reference (#N) handed over from the Issues panel once generation/amend/commit settles.
  useEffect(() => {
    if (!pendingIssueRef || generating || loadingMessage || pending) return;
    setSummary((current) => insertIssueReference(current, pendingIssueRef.number));
    onIssueRefConsumed?.();
    requestAnimationFrame(() => title.current?.focus({ preventScroll: true }));
  }, [pendingIssueRef, generating, loadingMessage, pending, onIssueRefConsumed]);
  const generateBlocked =
    pending || loading || loadingMessage || conflicts > 0 || (!staged && !unstaged && !amendHead);
  // Composing works on every local change, so it waits for a plain commit and for a message being written.
  const composeBlocked = generateBlocked || generating || !!amendHead;
  const generatingRun = useRef(false);
  function stopGenerating() {
    if (!generatingRun.current) return;
    ++generation.current;
    generatingRun.current = false;
    setGenerating(false);
    void invoke("repository_cancel_commit_message", { path: repositoryPath }).catch(() => {});
  }
  // Stop generation when the form goes away or shows another repository.
  useEffect(() => stopGenerating, [repositoryPath]);
  function openAiMenu() {
    const anchor = aiMenuRef.current?.getBoundingClientRect();
    if (!anchor) return;
    setAiMenu(
      aiMenuPosition(
        anchor,
        { width: window.innerWidth, height: window.innerHeight },
        form.current?.getBoundingClientRect(),
      ),
    );
  }
  useEffect(() => {
    if (!aiMenu) return;
    aiMenuPopover.current?.focus({ preventScroll: true });
    const inside = (target: EventTarget | null) =>
      target instanceof Node &&
      (aiMenuRef.current?.contains(target) || aiMenuPopover.current?.contains(target));
    const close = (event: Event) => {
      if (!inside(event.target)) setAiMenu(null);
    };
    const dismiss = () => setAiMenu(null);
    document.addEventListener("pointerdown", close, true);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      document.removeEventListener("pointerdown", close, true);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [aiMenu]);
  useEffect(() => {
    if (pending || loading || loadingMessage) setAiMenu(null);
  }, [pending, loading, loadingMessage]);
  async function generateMessage() {
    if (generating) {
      stopGenerating();
      return;
    }
    if (generateBlocked) return;
    const id = ++generation.current;
    generatingRun.current = true;
    setGenerating(true);
    setGenerateError("");
    try {
      const preferences = gitPreferences();
      const instructions = preferences.commitMessagePrompt.trim() || defaultCommitMessagePrompt;
      const ai = {
        provider: preferences.aiProvider,
        model: preferences.aiModel,
        reasoning: preferences.aiReasoning,
      };
      const result = await invoke<{ summary: string; description: string }>(
        "repository_generate_commit_message",
        { path: repositoryPath, instructions, amend: !!amendHead, ai },
      );
      if (id !== generation.current) return;
      setSummary(result.summary);
      setDescription(result.description);
      if (result.description) setDescriptionOpen(true);
      title.current?.focus({ preventScroll: true });
    } catch (cause) {
      if (id === generation.current) setGenerateError(String(cause));
    } finally {
      if (id === generation.current) {
        generatingRun.current = false;
        setGenerating(false);
      }
    }
  }
  async function submit(stageAll: boolean) {
    if (reason || submitting.current) return;
    submitting.current = true;
    setError("");
    try {
      await onCommit(summary, description, amendHead, stageAll, skipHooks);
      setSummary("");
      setDescription("");
      setAmendHead(null);
      setSkipHooks(skipHooksByDefault);
      draft.current = null;
      title.current?.focus({ preventScroll: true });
    } catch (cause) {
      setError(String(cause));
    } finally {
      submitting.current = false;
    }
  }
  async function toggleAmend(checked: boolean) {
    const id = ++request.current;
    setError("");
    if (!checked) {
      setAmendHead(null);
      setLoadingMessage(false);
      if (draft.current) {
        setSummary(draft.current.summary);
        setDescription(draft.current.description);
        setDescriptionOpen(draft.current.descriptionOpen);
        draft.current = null;
      }
      return;
    }
    if (!head) return;
    draft.current = { summary, description, descriptionOpen };
    setLoadingMessage(true);
    setAmendHead(head);
    try {
      const details = await invoke<CommitDetails>("repository_commit_details", {
        path: repositoryPath,
        commitId: head,
      });
      if (id !== request.current) return;
      const body = details.message.split("\n").slice(1).join("\n").trim();
      setSummary(details.subject);
      setDescription(body);
      if (body) setDescriptionOpen(true);
    } catch (cause) {
      if (id === request.current) {
        setError(String(cause));
        setAmendHead(null);
        draft.current = null;
      }
    } finally {
      if (id === request.current) setLoadingMessage(false);
    }
  }
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (
        !form.current?.offsetParent ||
        event.defaultPrevented ||
        event.repeat ||
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        (event.target instanceof Element && event.target.closest("dialog[open]"))
      )
        return;
      if (event.shiftKey && event.key.toLowerCase() === "m") {
        event.preventDefault();
        title.current?.focus();
      } else if (!event.shiftKey && event.key === "Enter") {
        event.preventDefault();
        form.current.requestSubmit();
      }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);
  return (
    <>
      <form
        ref={form}
        className="commit-form"
        aria-labelledby={`${formId}-commit-form-title`}
        aria-busy={pending}
        onSubmit={async (event) => {
          event.preventDefault();
          await submit(stageAll);
        }}
      >
        <h2 id={`${formId}-commit-form-title`} className="sr-only">
          {t("commitForm.commitTo")} {branch}
        </h2>
        <fieldset disabled={pending || loadingMessage}>
          <div className="commit-message-group">
            <div className="commit-summary-field">
              <label className="sr-only" htmlFor={`${formId}-commit-summary`}>
                {t("commitForm.summary")}
              </label>
              <input
                ref={title}
                id={`${formId}-commit-summary`}
                value={summary}
                readOnly={generating}
                placeholder={
                  generating ? t("commitForm.generatingMessage") : t("commitForm.summary")
                }
                autoComplete="off"
                spellCheck={false}
                aria-describedby={`${formId}-commit-summary-count ${formId}-commit-ready-hint`}
                onChange={(event) => setSummary(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.altKey) {
                    event.preventDefault();
                    setDescriptionOpen(true);
                    requestAnimationFrame(() => body.current?.focus());
                  }
                }}
              />
              <span className="commit-summary-tools">
                <span
                  id={`${formId}-commit-summary-count`}
                  className={remaining < 0 ? "commit-length-warning" : length ? "" : "sr-only"}
                  title={t("commitForm.summaryLengthHint")}
                >
                  {remaining}
                </span>
              </span>
              <span className="commit-length-meter" aria-hidden="true">
                <i
                  className={length > 72 ? "over" : length > 50 ? "long" : ""}
                  style={{ width: `${Math.min(length / 72, 1) * 100}%` }}
                />
              </span>
            </div>
            <div className="commit-message-tools">
              <LayoutDetails
                className="commit-description"
                section="commit:description"
                defaultOpen={false}
              >
                <summary>
                  <Icon name="chevron-down" size={14} />
                  <span>{t("commitForm.description")}</span>
                  {description.trim() && (
                    <span className="commit-description-preview">
                      {description.trim().split("\n")[0]}
                    </span>
                  )}
                </summary>
                <label className="sr-only" htmlFor={`${formId}-commit-description`}>
                  {t("commitForm.description")}
                </label>
                <textarea
                  ref={body}
                  id={`${formId}-commit-description`}
                  value={description}
                  placeholder={t("commitForm.descriptionPlaceholder")}
                  rows={3}
                  readOnly={generating}
                  spellCheck={false}
                  onChange={(event) => setDescription(event.target.value)}
                />
              </LayoutDetails>
              <div
                ref={aiMenuRef}
                className="commit-ai-split"
                role="group"
                aria-label={t("commitForm.aiActions")}
              >
                <button
                  type="button"
                  className={`generate-message${generating ? " is-generating" : ""}`}
                  disabled={!generating && generateBlocked}
                  aria-label={
                    generating ? t("commitForm.stopGenerating") : t("commitForm.generateMessage")
                  }
                  title={
                    generating
                      ? t("commitForm.stopGenerating")
                      : t("commitForm.generateMessageHint")
                  }
                  onClick={() => {
                    setAiMenu(null);
                    void generateMessage();
                  }}
                >
                  <Icon name={generating ? "square" : "sparkles"} size={generating ? 9 : 13} />
                  <span>
                    {generating ? t("commitForm.aiStopShort") : t("commitForm.aiGenerateShort")}
                  </span>
                </button>
                <button
                  ref={aiMenuButton}
                  type="button"
                  className="commit-ai-more"
                  disabled={generateBlocked && composeBlocked}
                  aria-label={t("commitForm.aiMenu")}
                  aria-haspopup="menu"
                  aria-expanded={aiMenu !== null}
                  title={t("commitForm.aiMenu")}
                  onClick={() => {
                    if (aiMenu) setAiMenu(null);
                    else openAiMenu();
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "ArrowDown") {
                      event.preventDefault();
                      openAiMenu();
                    }
                  }}
                >
                  <Icon name="chevron-down" size={11} />
                </button>
              </div>
            </div>
          </div>
          <div className="commit-options">
            <label className="amend-checkbox">
              <input
                type="checkbox"
                checked={!!amendHead}
                disabled={!head || pending || loading}
                onChange={(event) => void toggleAmend(event.target.checked)}
              />
              {t("commitForm.amendLastCommit")}
            </label>
            <details>
              <summary>
                {skipHooks && (
                  <span className="skip-hooks-warning">
                    <Icon name="triangle-alert" size={13} />
                    {t("commitForm.skipHooks")}
                  </span>
                )}
                {t("commitForm.options")}
                <Icon name="chevron-down" size={12} />
              </summary>
              <label className="amend-checkbox" title={t("commitForm.skipHooksHint")}>
                <input
                  type="checkbox"
                  checked={skipHooks}
                  onChange={(event) => setSkipHooks(event.target.checked)}
                />
                {t("commitForm.skipHooks")}
              </label>
              <WipButton
                label={t("commitForm.signedCommit")}
                icon="shield-check"
                className="signed-commit"
              />
            </details>
          </div>
          <div className="commit-submit-group">
            {amendHead && <p className="amend-warning">{t("commitForm.amendDescription")}</p>}
            {generateError && (
              <div className="commit-error" role="alert">
                <strong>{t("commitForm.error.messageNotGenerated")}</strong>
                <p>{message(generateError)}</p>
              </div>
            )}
            {error && (
              <div className="commit-error" role="alert">
                <strong>{t("commitForm.error.notCreated")}</strong>
                <p>{message(error)}</p>
              </div>
            )}
            <p
              id={`${formId}-commit-ready-hint`}
              className={reason ? "commit-ready-hint" : "commit-ready-hint sr-only"}
            >
              {reason || t("commitForm.ready")}
            </p>
            <button
              className="create-commit"
              type="submit"
              disabled={!!reason}
              title={
                reason ||
                (stageAll
                  ? t("commitForm.stageAllAndCommitShortcut", { modifier: modifierKey })
                  : t("commitForm.createShortcut", { modifier: modifierKey }))
              }
            >
              <Icon name="check" />
              {pending
                ? t("commitForm.creating")
                : amendHead
                  ? t("commitForm.amendLastCommitTitle")
                  : stageAll
                    ? t("commitForm.stageAllAndCommit")
                    : staged
                      ? t("commitForm.commitFiles", { count: staged })
                      : t("common.commit")}
              <kbd aria-hidden="true">{isMac ? "⌘↵" : "Ctrl+↵"}</kbd>
            </button>
          </div>
        </fieldset>
      </form>
      {/* Portaled outside the scroll-clipped commit form so the menu is never cut off at panel edges. */}
      {aiMenu &&
        createPortal(
          <div
            ref={aiMenuPopover}
            className="commit-ai-menu"
            role="menu"
            aria-label={t("commitForm.aiActions")}
            tabIndex={-1}
            style={aiMenu}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Escape") {
                event.preventDefault();
                setAiMenu(null);
                aiMenuButton.current?.focus();
              }
            }}
          >
            <button
              type="button"
              role="menuitem"
              disabled={!generating && generateBlocked}
              onClick={() => {
                setAiMenu(null);
                void generateMessage();
              }}
            >
              <Icon name="sparkles" size={13} />
              <span>
                <strong>{t("commitForm.generateMessage")}</strong>
                <small>{t("commitForm.generateMessageHint")}</small>
              </span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="compose-commits"
              disabled={composeBlocked}
              onClick={() => {
                setAiMenu(null);
                setComposing(true);
              }}
            >
              <Icon name="layers" size={13} />
              <span>
                <strong>{t("commitComposer.open")}</strong>
                <small>{t("commitComposer.openHint")}</small>
              </span>
            </button>
          </div>,
          document.body,
        )}
      {/* Outside the form, so Enter in the dialog never submits the commit below it. */}
      {composing && (
        <CommitComposerDialog
          repositoryPath={repositoryPath}
          skipHooks={skipHooks}
          onCreate={onCompose}
          onClose={() => setComposing(false)}
        />
      )}
    </>
  );
}
