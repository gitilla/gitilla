import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { showToast } from "./Toasts";
import ConfirmDialog from "./ConfirmDialog";
import { editedConflictText as editedFileText } from "./conflicts";
import "./FileEditor.css";

export type FileRequest = { action: "create" | "edit" | "delete"; path: string };
export type FileDraft = { path: string; original: string | null };
const labels = {
  create: "fileEditor.createFile",
  edit: "fileEditor.editFile",
  delete: "file.delete",
};
const icons = { create: "plus", edit: "square-pen", delete: "trash-2" };

export function FileDialog({
  request,
  repositoryPath,
  operation,
  onBusyChange,
  onDraft,
  onClose,
  onDeleted,
}: {
  request: FileRequest;
  repositoryPath: string;
  operation: { current: boolean };
  onBusyChange: (busy: boolean) => void;
  onDraft: (draft: FileDraft) => void;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const { t, message } = useI18n();
  const id = useId(),
    dialog = useRef<HTMLDialogElement>(null);
  const [path, setPath] = useState(request.path);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    const element = dialog.current!,
      previous = document.activeElement as HTMLElement | null;
    element.showModal();
    return () => {
      element.close();
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  async function submit() {
    if (pending || operation.current || !path) return;
    if (request.action === "create") {
      onDraft({ path, original: null });
      return;
    }
    operation.current = true;
    onBusyChange(true);
    setPending(true);
    try {
      const original = await invoke<string | null>("repository_file", {
        path: repositoryPath,
        filePath: path,
        action: request.action === "edit" ? "read" : "delete",
        confirmed: request.action === "delete",
      });
      if (request.action === "edit") {
        if (original === null) throw new Error(t("fileEditor.contentUnavailable"));
        onDraft({ path, original });
      } else {
        showToast({ text: t("fileEditor.deleted") });
        onDeleted();
      }
    } catch (cause) {
      showToast({
        title: t("fileEditor.error.operationFailed"),
        text: message(String(cause)),
        error: true,
      });
    } finally {
      operation.current = false;
      onBusyChange(false);
      setPending(false);
    }
  }
  return (
    <dialog
      className="git-dialog"
      ref={dialog}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) onClose();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name={icons[request.action]} size={14} />
          </span>
          <div>
            <h2 id={id}>{t(labels[request.action])}</h2>
            <p>{t("diff.workingDirectory")}</p>
          </div>
        </header>
        <fieldset disabled={pending}>
          <label>
            {t("fileEditor.relativePath")}
            <input
              autoFocus={request.action !== "delete" || !request.path}
              required
              value={path}
              onChange={(event) => setPath(event.target.value)}
              spellCheck={false}
              autoComplete="off"
              placeholder="src/file.txt"
            />
          </label>
          <p className={`dialog-note${request.action === "delete" ? " is-danger" : ""}`}>
            <Icon name="info" size={14} />
            {t(
              request.action === "delete"
                ? "fileEditor.deleteDescription"
                : request.action === "create"
                  ? "fileEditor.createDescription"
                  : "fileEditor.editDescription",
            )}
          </p>
        </fieldset>
        <footer>
          <button
            type="button"
            autoFocus={request.action === "delete" && !!request.path}
            disabled={pending}
            onClick={onClose}
          >
            {t("common.cancel")}
          </button>
          <button
            className={request.action === "delete" ? "dialog-danger" : "primary"}
            disabled={pending || !path}
          >
            {t(request.action === "delete" ? "file.delete" : "fileEditor.openEditor")}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

export default function FileEditor({
  draft,
  repositoryPath,
  active,
  operation,
  onBusyChange,
  onClose,
  onSaved,
  wordWrap = false,
}: {
  wordWrap?: boolean;
  draft: FileDraft;
  repositoryPath: string;
  active: boolean;
  operation: { current: boolean };
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t, message } = useI18n();
  const id = useId(),
    editor = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(draft.original ?? "");
  const [pending, setPending] = useState(false),
    [closing, setClosing] = useState(false);
  const dirty = text !== (draft.original ?? "");
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    operation.current = true;
    onBusyChange(true);
    editor.current?.focus();
    return () => {
      operation.current = false;
      onBusyChange(false);
      requestAnimationFrame(() => {
        if (previous?.isConnected) previous.focus();
      });
    };
  }, []);
  function close() {
    if (!pending) {
      if (dirty) setClosing(true);
      else onClose();
    }
  }
  async function save() {
    if (pending || (draft.original !== null && !dirty)) return;
    setPending(true);
    try {
      await invoke("repository_file", {
        path: repositoryPath,
        filePath: draft.path,
        action: draft.original === null ? "create" : "save",
        content: text,
        expected: draft.original,
      });
      showToast({ text: t(draft.original === null ? "fileEditor.created" : "fileEditor.saved") });
      onSaved();
    } catch (cause) {
      showToast({
        title: t("fileEditor.error.saveFailed"),
        text: message(String(cause)),
        error: true,
      });
    } finally {
      setPending(false);
    }
  }
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (!active || event.defaultPrevented || document.querySelector("dialog[open]")) return;
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "s"
      ) {
        event.preventDefault();
        void save();
      } else if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [active, text, pending, dirty]);
  return (
    <section className="diff-panel file-editor" aria-labelledby={id} aria-busy={pending}>
      <header className="diff-header">
        <Icon name="square-pen" size={14} />
        <h2 id={id} title={draft.path}>
          {draft.path}
        </h2>
        <span className="diff-group">
          {t(draft.original === null ? "fileEditor.newFile" : "diff.workingDirectory")}
          {dirty ? ` · ${t("fileEditor.unsavedChanges")}` : ""}
        </span>
        <button
          className="icon-button"
          disabled={pending}
          aria-label={t("fileEditor.close")}
          title={t("fileEditor.close")}
          onClick={close}
        >
          <Icon name="x" size={14} />
        </button>
      </header>
      <textarea
        ref={editor}
        className="file-editor-input"
        aria-label={t("diff.fileContents")}
        value={text}
        disabled={pending}
        spellCheck={false}
        wrap={wordWrap ? "soft" : "off"}
        onChange={(event) => {
          setText(editedFileText(event.target.value, draft.original ?? ""));
        }}
      />
      <footer className="file-editor-footer">
        <span className="dialog-hint">
          {t("common.save")}{" "}
          <kbd>
            {typeof navigator !== "undefined" && /Mac/.test(navigator.platform) ? "⌘" : "Ctrl"}+S
          </kbd>
        </span>
        <span className="dialog-spacer" />
        <button disabled={pending} onClick={close}>
          {t("common.cancel")}
        </button>
        <button
          className="primary"
          disabled={pending || (draft.original !== null && !dirty)}
          onClick={() => void save()}
        >
          {t(draft.original === null ? "fileEditor.createFile" : "common.save")}
        </button>
      </footer>
      {closing && (
        <ConfirmDialog
          title={t("fileEditor.discardTitle")}
          description={t("fileEditor.discardDescription")}
          confirm={t("conflicts.discardAndClose")}
          busy={pending}
          onClose={() => setClosing(false)}
          onConfirm={onClose}
        />
      )}
    </section>
  );
}
