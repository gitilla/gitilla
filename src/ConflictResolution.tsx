import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { conflictParts, composeConflict, editedConflictText, hasConflictMarkers, type ConflictFile, type ConflictPart, type LineChoices } from "./conflicts";
import "./ConflictResolution.css";

export function ConflictChoices({ parts, choices, onChange, disabled }: { parts: ConflictPart[]; choices: LineChoices; onChange: (choices: LineChoices) => void; disabled: boolean }) {
  const { t } = useI18n();
  return <div className="conflict-inputs">{(["ours", "theirs"] as const).map((side) => <section key={side} className={`conflict-side ${side}`} aria-label={t(side === "ours" ? "Versione corrente (A)" : "Versione in arrivo (B)")}>
    <h3>{t(side === "ours" ? "Versione corrente (A)" : "Versione in arrivo (B)")}</h3>
    {parts.map((part, index) => part.kind === "context" ? <pre key={index} className="conflict-context">{part.text}</pre> : <fieldset key={index} disabled={disabled} className="conflict-block"><legend>{t("Blocco {number}", { number: parts.slice(0, index + 1).filter((part) => part.kind === "conflict").length })}</legend>
      <button type="button" onClick={() => onChange({ ...choices, [index]: { ours: [], theirs: [], [side]: part[side].map((_, i) => i) } })}>{t(side === "ours" ? "Usa questo blocco corrente" : "Usa questo blocco in arrivo")}</button>
      {part[side].length === 0 && <p>{t("Nessuna riga in questa versione")}</p>}
      {part[side].map((line, number) => <label className="conflict-line" key={number}><input type="checkbox" checked={choices[index]?.[side].includes(number) ?? false} aria-label={t("Includi riga {line} del blocco {block}, versione {side}", { line: number + 1, block: parts.slice(0, index + 1).filter((part) => part.kind === "conflict").length, side: side === "ours" ? "A" : "B" })} onChange={(event) => {
        const selected = choices[index] ?? { ours: [], theirs: [] };
        onChange({ ...choices, [index]: { ...selected, [side]: event.target.checked ? [...selected[side], number] : selected[side].filter((i) => i !== number) } });
      }} /><code>{line.replace(/\r?\n$/, "") || " "}</code></label>)}
      <button type="button" className="conflict-omit" onClick={() => onChange({ ...choices, [index]: { ours: [], theirs: [] } })}>{t("Escludi entrambe le versioni del blocco")}</button>
    </fieldset>)}
  </section>)}</div>;
}

export default function ConflictResolution({ repositoryPath, filePath, operation, onBusyChange, onClose, onResolved }: {
  repositoryPath: string; filePath: string; operation: { current: boolean }; onBusyChange: (value: boolean) => void; onClose: () => void; onResolved: () => void;
}) {
  const { t, message } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [snapshot, setSnapshot] = useState<ConflictFile | null>(null);
  const [text, setText] = useState("");
  const [choice, setChoice] = useState<"ours" | "theirs" | "result">("result");
  const [choices, setChoices] = useState<LineChoices>({});
  const [loading, setLoading] = useState(true), [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [manual, setManual] = useState(false);
  const [dirty, setDirty] = useState(false), [closing, setClosing] = useState<"close" | "reload" | null>(null), [reload, setReload] = useState(0);
  useEffect(() => {
    const element = dialog.current!, previous = document.activeElement as HTMLElement | null;
    // Reserve app mutations while the modal owns an unsaved result; external Git is checked on save.
    operation.current = true; onBusyChange(true); element.showModal();
    return () => { element.close(); operation.current = false; onBusyChange(false); previous?.focus(); };
  }, []);
  useEffect(() => {
    let active = true; setLoading(true); setSnapshot(null); setError("");
    invoke<ConflictFile>("repository_conflict", { path: repositoryPath, filePath })
      .then((file) => { if (!active) return; setSnapshot(file); setText(file.worktree ?? ""); setChoice(file.worktree === null && !file.ours ? "ours" : file.worktree === null && !file.theirs ? "theirs" : "result"); setChoices({}); setDirty(false); setManual(false); })
      .catch((cause) => { if (active) setError(String(cause)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [repositoryPath, filePath, reload]);
  const parts = useMemo(() => snapshot ? conflictParts(snapshot.worktree ?? "", snapshot.markerSize) : null, [snapshot]);
  const deleted = choice !== "result" && snapshot?.[choice] === null;
  const output = choice === "result" ? text : snapshot?.[choice]?.text ?? "";
  const unresolved = !!snapshot && !deleted && hasConflictMarkers(output, snapshot.markerSize);
  function close() { if (pending) return; if (dirty) setClosing("close"); else onClose(); }
  async function save() {
    if (!snapshot || loading || pending || unresolved) return;
    setPending(true); setError("");
    try { await invoke("repository_resolve_conflict", { path: repositoryPath, expected: snapshot, choice, content: text }); onResolved(); }
    catch (cause) { setError(String(cause)); }
    finally { setPending(false); }
  }
  return <dialog ref={dialog} className="conflict-dialog" aria-labelledby="conflict-title" onCancel={(event) => { event.preventDefault(); close(); }} onKeyDown={(event) => event.stopPropagation()}>
    <header><div><h2 id="conflict-title">{t("Risolvi conflitto")}</h2><code>{filePath}</code></div><button disabled={pending} onClick={close}>{t("Annulla")}</button></header>
    {closing ? <div className="conflict-close"><p>{t(closing === "close" ? "Scartare le scelte non salvate e chiudere l’editor?" : "Scartare le scelte non salvate e ricaricare le versioni?")}</p><button onClick={() => setClosing(null)}>{t("Continua a risolvere")}</button><button onClick={() => { if (closing === "close") onClose(); else { setClosing(null); setReload((n) => n + 1); } }}>{t(closing === "close" ? "Scarta e chiudi" : "Scarta e ricarica")}</button></div> : <>
      {error && <div className="error" role="alert">{message(error)}</div>}
      {loading ? <p role="status">{t("Caricamento delle versioni in conflitto…")}</p> : snapshot && <>
        <p className="conflict-explanation">{t("Durante un rebase, A contiene il branch di destinazione. Controlla il risultato prima di salvare.")}</p>
        <div className="conflict-whole">{(["ours", "theirs"] as const).map((side) => <button key={side} disabled={pending} aria-pressed={choice === side} onClick={() => { setChoice(side); setDirty(true); setManual(false); }}>{t(side === "ours" ? "Usa intera versione corrente (A)" : "Usa intera versione in arrivo (B)")}{snapshot[side] === null && ` · ${t("Elimina file")}`}</button>)}</div>
        {parts?.some((part) => part.kind === "conflict") ? <ConflictChoices parts={parts} choices={choices} disabled={pending || manual} onChange={(next) => { setChoices(next); setText(composeConflict(parts, next)); setChoice("result"); setDirty(true); }} /> : <div className="conflict-inputs">{(["ours", "theirs"] as const).map((side) => <section className={`conflict-side ${side}`} key={side}><h3>{t(side === "ours" ? "Versione corrente (A)" : "Versione in arrivo (B)")}</h3><pre>{snapshot[side]?.text ?? t("File assente in questa versione")}</pre></section>)}</div>}
        {manual && parts?.some((part) => part.kind === "conflict") && <button className="conflict-reset-manual" disabled={pending} onClick={() => { setText(composeConflict(parts ?? [], choices)); setManual(false); }}>{t("Scarta modifiche manuali e torna alle righe")}</button>}
        <div className="conflict-output"><label htmlFor="conflict-result">{t("Risultato")}</label>{deleted ? <p className="notice">{t("Il file verrà eliminato e la cancellazione sarà aggiunta allo stage.")}</p> : <textarea id="conflict-result" aria-label={t("Risultato della risoluzione")} value={output} disabled={pending} spellCheck={false} onChange={(event) => { setText(editedConflictText(event.target.value, snapshot.worktree ?? output)); setChoice("result"); setDirty(true); setManual(true); }} />}</div>
        <p className="conflict-state" role="status">{unresolved ? t("Scegli le righe o una versione intera, oppure rimuovi i marcatori dal risultato.") : t("Il salvataggio aggiorna questo file e lo aggiunge allo stage senza creare un commit.")}</p>
      </>}
      <footer><button disabled={pending || loading} onClick={() => { if (!dirty) setReload((n) => n + 1); else setClosing("reload"); }}>{t("Ricarica versioni")}</button><button className="primary" disabled={!snapshot || loading || pending || unresolved} onClick={() => void save()}>{pending ? t("Salvataggio…") : t("Salva e segna risolto")}</button></footer>
    </>}
  </dialog>;
}
