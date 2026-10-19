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
const labels = { create: "Crea file", edit: "Modifica file", delete: "Elimina file" };
const icons = { create: "plus", edit: "square-pen", delete: "trash-2" };

export function FileDialog({ request, repositoryPath, operation, onBusyChange, onDraft, onClose, onDeleted }: {
  request: FileRequest; repositoryPath: string; operation: { current: boolean }; onBusyChange: (busy: boolean) => void;
  onDraft: (draft: FileDraft) => void; onClose: () => void; onDeleted: () => void;
}) {
  const { t, message } = useI18n();
  const id = useId(), dialog = useRef<HTMLDialogElement>(null);
  const [path, setPath] = useState(request.path);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    const element = dialog.current!, previous = document.activeElement as HTMLElement | null;
    element.showModal();
    return () => { element.close(); if (previous?.isConnected) previous.focus(); };
  }, []);
  async function submit() {
    if (pending || operation.current || !path) return;
    if (request.action === "create") { onDraft({ path, original: null }); return; }
    operation.current = true; onBusyChange(true); setPending(true);
    try {
      const original = await invoke<string | null>("repository_file", { path: repositoryPath, filePath: path, action: request.action === "edit" ? "read" : "delete", confirmed: request.action === "delete" });
      if (request.action === "edit") {
        if (original === null) throw new Error(t("Contenuto del file non disponibile."));
        onDraft({ path, original });
      } else { showToast({ text: t("File eliminato.") }); onDeleted(); }
    } catch (cause) { showToast({ title: t("Operazione sul file non riuscita"), text: message(String(cause)), error: true }); }
    finally { operation.current = false; onBusyChange(false); setPending(false); }
  }
  return <dialog className="git-dialog" ref={dialog} aria-labelledby={id} onCancel={(event) => { event.preventDefault(); if (!pending) onClose(); }}>
    <form onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <header className="dialog-header"><span className="dialog-glyph"><Icon name={icons[request.action]} size={14} /></span><div><h2 id={id}>{t(labels[request.action])}</h2><p>{t("Directory di lavoro")}</p></div></header>
      <fieldset disabled={pending}><label>{t("Percorso relativo al repository")}<input autoFocus={request.action !== "delete" || !request.path} required value={path} onChange={(event) => setPath(event.target.value)} spellCheck={false} autoComplete="off" placeholder="src/file.txt" /></label>
        <p className={`dialog-note${request.action === "delete" ? " is-danger" : ""}`}><Icon name="info" size={14} />{t(request.action === "delete" ? "Il file sarà eliminato definitivamente. Git non può recuperare i file non tracciati o le modifiche non salvate in un commit. Lo stage resta invariato. L’operazione non si può annullare." : request.action === "create" ? "Indica una cartella esistente. Il file verrà creato quando salvi nell’editor, senza sovrascrivere file esistenti." : "Apri la versione nella directory di lavoro, anche se il file è già in stage.")}</p>
      </fieldset>
      <footer><button type="button" autoFocus={request.action === "delete" && !!request.path} disabled={pending} onClick={onClose}>{t("Annulla")}</button><button className={request.action === "delete" ? "dialog-danger" : "primary"} disabled={pending || !path}>{t(request.action === "delete" ? "Elimina file" : "Apri editor")}</button></footer>
    </form>
  </dialog>;
}

export default function FileEditor({ draft, repositoryPath, active, operation, onBusyChange, onClose, onSaved }: {
  draft: FileDraft; repositoryPath: string; active: boolean; operation: { current: boolean }; onBusyChange: (busy: boolean) => void; onClose: () => void; onSaved: () => void;
}) {
  const { t, message } = useI18n();
  const id = useId(), editor = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(draft.original ?? "");
  const [pending, setPending] = useState(false), [closing, setClosing] = useState(false);
  const dirty = text !== (draft.original ?? "");
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    operation.current = true; onBusyChange(true); editor.current?.focus();
    return () => { operation.current = false; onBusyChange(false); requestAnimationFrame(() => { if (previous?.isConnected) previous.focus(); }); };
  }, []);
  function close() { if (!pending) { if (dirty) setClosing(true); else onClose(); } }
  async function save() {
    if (pending || (draft.original !== null && !dirty)) return;
    setPending(true);
    try {
      await invoke("repository_file", { path: repositoryPath, filePath: draft.path, action: draft.original === null ? "create" : "save", content: text, expected: draft.original });
      showToast({ text: t(draft.original === null ? "File creato." : "File salvato.") }); onSaved();
    } catch (cause) { showToast({ title: t("Salvataggio non riuscito"), text: message(String(cause)), error: true }); }
    finally { setPending(false); }
  }
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (!active || event.defaultPrevented || document.querySelector("dialog[open]")) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "s") { event.preventDefault(); void save(); }
      else if (event.key === "Escape") { event.preventDefault(); close(); }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [active, text, pending, dirty]);
  return <section className="diff-panel file-editor" aria-labelledby={id} aria-busy={pending}>
    <header className="diff-header"><Icon name="square-pen" size={14} /><h2 id={id} title={draft.path}>{draft.path}</h2><span className="diff-group">{t(draft.original === null ? "Nuovo file" : "Directory di lavoro")}{dirty ? ` · ${t("Modifiche non salvate")}` : ""}</span><button className="icon-button" disabled={pending} aria-label={t("Chiudi editor")} title={t("Chiudi editor")} onClick={close}><Icon name="x" size={14} /></button></header>
    <textarea ref={editor} className="file-editor-input" aria-label={t("Contenuto del file")} value={text} disabled={pending} spellCheck={false} wrap="off" onChange={(event) => {
      setText(editedFileText(event.target.value, draft.original ?? ""));
    }} />
    <footer className="file-editor-footer"><span className="dialog-hint">{t("Salva")} <kbd>{typeof navigator !== "undefined" && /Mac/.test(navigator.platform) ? "⌘" : "Ctrl"}+S</kbd></span><span className="dialog-spacer" /><button disabled={pending} onClick={close}>{t("Annulla")}</button><button className="primary" disabled={pending || (draft.original !== null && !dirty)} onClick={() => void save()}>{t(draft.original === null ? "Crea file" : "Salva")}</button></footer>
    {closing && <ConfirmDialog title={t("Scartare le modifiche all’editor?")} description={t("Le modifiche non salvate andranno perse. Il file sul disco resta invariato.")} confirm={t("Scarta e chiudi")} busy={pending} onClose={() => setClosing(false)} onConfirm={onClose} />}
  </section>;
}
