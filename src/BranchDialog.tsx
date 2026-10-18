import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { GitRef } from "./HistoryGraph";
import { useI18n } from "./i18n";
import "./RepositoryDialogs.css";

export type BranchRequest = { action: "create" | "checkout" | "rename" | "tag" | "reset"; kind: string; name: string };

export default function BranchDialog({ request, references, repositoryPath, busy, operation, onBusyChange, onClose, onRefresh, onCheckout }: {
  request: BranchRequest; references: GitRef[]; repositoryPath: string; busy: boolean; operation: { current: boolean };
  onBusyChange: (busy: boolean) => void; onClose: () => void; onRefresh: () => void; onCheckout: () => void;
}) {
  const { t, message } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [action, setAction] = useState(request.action);
  const [source, setSource] = useState(`${request.kind}:${request.name}`);
  const [name, setName] = useState(request.action === "reset" ? "mixed" : "");
  const commitOnly = action === "tag" || action === "reset";
  const [error, setError] = useState("");
  const choices = references.filter((ref) => ["local", "remote", "tag"].includes(ref.kind) && !(ref.kind === "remote" && ref.name.endsWith("/HEAD")));
  if (request.kind === "commit") choices.push({ kind: "commit", name: request.name, target: request.name, current: false });
  const [kind, ...parts] = source.split(":");
  const reference = parts.join(":");
  const labels = { create: "Crea branch", checkout: "Checkout", rename: "Rinomina branch", tag: "Crea tag", reset: "Reset al commit" };
  const resetModes = { soft: "Soft · mantiene stage e file", mixed: "Mixed · mantiene i file, svuota lo stage", hard: "Hard · scarta tutte le modifiche locali" };
  useEffect(() => { const element = dialog.current!; const previous = document.activeElement as HTMLElement | null; element.showModal(); element.querySelector<HTMLInputElement>("input")?.focus(); return () => { element.close(); previous?.focus(); }; }, []);
  return <dialog ref={dialog} className="git-dialog" aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); if (!operation.current) onClose(); }} onKeyDown={(event) => event.stopPropagation()}>
    <form aria-busy={busy} onSubmit={async (event) => {
      event.preventDefault(); if (operation.current || busy) return;
      operation.current = true; onBusyChange(true); setError("");
      try {
        await invoke("repository_branch", { path: repositoryPath, action, kind, name: reference, newName: name });
        if (action !== "rename" && action !== "tag") onCheckout();
        onClose();
      } catch (cause) { setError(String(cause)); }
      finally { operation.current = false; onBusyChange(false); onRefresh(); }
    }}>
      <h2 id={titleId}>{t(labels[action])}</h2>
      <fieldset disabled={busy}>
        {commitOnly ? <p className="hint">{t("Commit")} <code>{request.name.slice(0, 8)}</code></p> : <><label>{t("Operazione")}<select value={action} onChange={(event) => { const next = event.target.value as typeof action; setAction(next); if ((next === "rename" && kind !== "local") || (next === "checkout" && kind === "head")) { const target = references.find((r) => r.kind === "local" && r.current) ?? references.find((r) => r.kind === "local") ?? (next === "checkout" ? choices[0] : undefined); setSource(target ? `${target.kind}:${target.name}` : "local:"); } }}>{Object.entries(labels).filter(([value]) => value !== "tag" && value !== "reset").map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}</select></label>
        <label>{t(action === "create" ? "Crea da" : "Riferimento")}<select value={source} onChange={(event) => setSource(event.target.value)}>
          {action === "create" && <option value="head:HEAD">HEAD</option>}
          {choices.filter((ref) => action !== "rename" || ref.kind === "local").map((ref) => <option key={`${ref.kind}:${ref.name}`} value={`${ref.kind}:${ref.name}`}>{ref.kind} / {ref.name}</option>)}
        </select></label></>}
        {action === "reset" && <label>{t("Modalità")}<select value={name} onChange={(event) => setName(event.target.value)}>{Object.entries(resetModes).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}</select></label>}
        {action === "reset" && name === "hard" && <p className="notice">{t("Le modifiche non salvate in un commit andranno perse.")}</p>}
        {action === "tag" && <label>{t("Nome tag")}<input autoFocus required value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" spellCheck={false} placeholder="v1.0.0" /></label>}
        {!commitOnly && action !== "checkout" && <label>{t("Nome branch")}<input autoFocus required value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" spellCheck={false} placeholder="feature/…" /></label>}
        {action === "checkout" && (kind === "tag" || kind === "commit") && <p className="notice">{t("Il checkout di un commit o tag separa HEAD. Crea un branch per salvare nuovi commit.")}</p>}
        {action === "checkout" && kind === "remote" && <p className="hint">{t("Verrà creato un branch locale che segue il branch remoto.")}</p>}
        {error && <p className="error" role="alert">{message(error)}</p>}
        <footer><button type="button" onClick={onClose}>{t("Annulla")}</button><button className="primary" disabled={(action !== "checkout" && !name.trim()) || !reference}>{busy ? t("Attendi…") : t(labels[action])}</button></footer>
      </fieldset>
    </form>
  </dialog>;
}
