import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { showToast } from "./Toasts";
import { ignoresShortcuts } from "./keyboard";
import { modifierKey, type Command } from "./CommandPalette";
import ConfirmDialog from "./ConfirmDialog";
import "./UndoControls.css";

export type UndoChange = { kind: string; name: string; from: string | null; to: string | null };
export type UndoStep = { id: number; kind: string; name: string; detail: string | null; changes: UndoChange[]; blocked: string | null; pushed: string[]; note: string | null };
type UndoState = { undo: UndoStep | null; redo: UndoStep | null };
type Direction = "undo" | "redo";
/** Other panels ask for an undo (e.g. the "Undo commit" toast) without owning the journal. */
export const undoEvent = "gitilla:undo";
export function requestUndo(path: string, kind: string) { window.dispatchEvent(new CustomEvent(undoEvent, { detail: { path, kind } })); }

const titles: Record<string, string> = {
  commit: "Commit «{name}»", amend: "Modifica del commit «{name}»", checkout: "Checkout di {name}", "branch-create": "Creazione del branch {name}",
  "branch-rename": "Rinomina {name}", "branch-delete": "Eliminazione di {name}", tag: "Creazione del tag {name}", reset: "Reset {detail} a {name}",
  merge: "Merge di {name}", rebase: "Rebase su {name}", "cherry-pick": "Cherry-pick di {name}", revert: "Revert di {name}", pull: "Pull da {name}",
  stash: "Stash «{name}»", "stash-drop": "Eliminazione dello stash «{name}»",
};
const changeTexts: Record<string, string> = {
  move: "{name}: {from} → {to}", checkout: "Checkout di {name}", create: "Crea il branch {name} su {to}", delete: "Elimina il branch {name}",
  "create-tag": "Crea il tag {name}", "delete-tag": "Elimina il tag {name}", "stash-apply": "Riporta le modifiche dello stash «{name}» nella directory di lavoro",
  "stash-save": "Salva di nuovo le modifiche in uno stash", "stash-restore": "Ripristina lo stash «{name}»", "stash-drop": "Elimina lo stash «{name}»",
};

export default function useUndo({ repositoryPath, refreshRevision, active, bare, operation, busy, onBusyChange, onRefresh }: {
  repositoryPath: string; refreshRevision: number; active: boolean; bare: boolean;
  operation: { current: boolean }; busy: boolean; onBusyChange: (busy: boolean) => void; onRefresh: () => void;
}) {
  const { t, message } = useI18n();
  const [state, setState] = useState<UndoState>({ undo: null, redo: null });
  const [confirm, setConfirm] = useState<{ direction: Direction; step: UndoStep } | null>(null);
  useEffect(() => {
    let current = true;
    if (bare) return;
    invoke<UndoState>("repository_undo_state", { path: repositoryPath }).then((value) => { if (current) setState(value); }).catch(() => { if (current) setState({ undo: null, redo: null }); });
    return () => { current = false; };
  }, [repositoryPath, refreshRevision, bare]);

  const title = (step: UndoStep) => t(titles[step.kind] ?? "{name}", { name: step.name, detail: step.detail ?? "" });
  const lines = (step: UndoStep) => step.changes.map((change) => t(changeTexts[change.kind] ?? "{name}", { name: change.name, from: change.from ?? "—", to: change.to ?? t("nessun commit") }));
  const unavailable = (direction: Direction) => {
    const step = state[direction];
    if (!step) return t(direction === "undo" ? "Niente da annullare" : "Niente da ripetere");
    return step.blocked ? message(step.blocked) : null;
  };
  const tooltip = (direction: Direction) => {
    const step = state[direction];
    const head = `${direction === "undo" ? "Undo" : "Redo"} (${modifierKey === "⌘" ? direction === "undo" ? "⌘Z" : "⇧⌘Z" : direction === "undo" ? "Ctrl+Z" : "Ctrl+Shift+Z"})`;
    if (!step) return `${head}\n${unavailable(direction)}`;
    return [`${head}: ${title(step)}`, ...lines(step), step.blocked && message(step.blocked), step.note && message(step.note), step.pushed.length ? t("Già su {remotes}: chiede conferma.", { remotes: step.pushed.join(", ") }) : null].filter(Boolean).join("\n");
  };

  const latest = useRef<(direction: Direction, kind?: string) => Promise<void>>(async () => {});
  async function run(direction: Direction, kind?: string, confirmed = false) {
    if (confirmed) setConfirm(null);
    if (operation.current || bare) return;
    let current: UndoState;
    try { current = await invoke<UndoState>("repository_undo_state", { path: repositoryPath }); }
    catch (cause) { showToast({ error: true, title: t(direction === "undo" ? "Undo non riuscito" : "Redo non riuscito"), text: message(String(cause)) }); return; }
    setState(current);
    const step = current[direction];
    if (!step || (kind && step.kind !== kind)) { showToast({ text: kind ? t("Questa operazione non è più l’ultima: usa Undo nella barra.") : t(direction === "undo" ? "Niente da annullare" : "Niente da ripetere"), error: !!kind }); return; }
    if (step.blocked) { showToast({ error: true, title: t(direction === "undo" ? "Undo non disponibile" : "Redo non disponibile"), text: message(step.blocked) }); return; }
    if (step.pushed.length && !confirmed) { setConfirm({ direction, step }); return; }
    operation.current = true; onBusyChange(true);
    try {
      const next = await invoke<UndoState>("repository_undo", { path: repositoryPath, direction, id: step.id, confirmed: step.pushed.length > 0 });
      setState(next);
      const opposite: Direction = direction === "undo" ? "redo" : "undo";
      showToast({ text: t(direction === "undo" ? "Annullato: {action}" : "Ripetuto: {action}", { action: title(step) }), action: next[opposite] ? { label: opposite === "undo" ? "Undo" : "Redo", run: () => void latest.current(opposite) } : undefined });
    } catch (cause) { showToast({ error: true, title: t(direction === "undo" ? "Undo non riuscito" : "Redo non riuscito"), text: message(String(cause)) }); }
    finally { operation.current = false; onBusyChange(false); setConfirm(null); onRefresh(); }
  }
  latest.current = (direction, kind) => run(direction, kind);

  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (!active || bare || event.defaultPrevented || event.repeat || event.altKey || ignoresShortcuts(event.target) || document.querySelector("dialog[open]")) return;
      const key = event.key.toLowerCase(), command = event.metaKey || event.ctrlKey;
      const direction: Direction | null = command && key === "z" ? (event.shiftKey ? "redo" : "undo") : event.ctrlKey && !event.metaKey && !event.shiftKey && key === "y" ? "redo" : null;
      if (!direction) return;
      event.preventDefault();
      void latest.current(direction);
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [active, bare]);
  useEffect(() => {
    const request = (event: Event) => { const detail = (event as CustomEvent<{ path: string; kind: string }>).detail; if (detail?.path === repositoryPath) void latest.current("undo", detail.kind); };
    window.addEventListener(undoEvent, request);
    return () => window.removeEventListener(undoEvent, request);
  }, [repositoryPath]);

  const disabled = (direction: Direction) => busy || bare || !!unavailable(direction);
  const button = (direction: Direction) => <button type="button" className={`undo-trigger${direction === "redo" ? " undo-redo" : ""}`} aria-label={tooltip(direction)} title={tooltip(direction)} disabled={disabled(direction)} onClick={() => void run(direction)}><Icon name="undo-2" /><span className="control-label">{direction === "undo" ? "Undo" : "Redo"}</span></button>;
  const command = (direction: Direction): Command => {
    const step = state[direction];
    return { id: direction, label: step ? `${direction === "undo" ? "Undo" : "Redo"}: ${title(step)}` : direction === "undo" ? "Undo" : "Redo", icon: "undo-2", shortcut: direction === "undo" ? [modifierKey, "Z"] : [modifierKey, "⇧", "Z"], disabled: disabled(direction), disabledReason: unavailable(direction) ?? undefined, run: () => void run(direction) };
  };
  return {
    toolbar: <div className="undo-toolbar" role="group" aria-label={t("Undo e redo")}>{button("undo")}{button("redo")}</div>,
    commands: [command("undo"), command("redo")],
    dialog: confirm && <ConfirmDialog busy={busy} title={t("Commit già inviati")} confirm={confirm.direction === "undo" ? "Undo" : "Redo"}
      description={t("{action} toglie dal repository locale commit che sono già su {remotes}. Il remoto resta com’è: per allinearlo servirebbe un push forzato, che Gitilla non fa da solo.", { action: title(confirm.step), remotes: confirm.step.pushed.join(", ") })}
      onClose={() => setConfirm(null)} onConfirm={() => void run(confirm.direction, undefined, true)} />,
  };
}
