import { useI18n } from "./i18n";
import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Icon } from "./WorkspaceControls";
import { ToastSlot } from "./Toasts";
import "./PushButton.css";

type PushInfo = { branch: string; remotes: string[]; defaultRemote: string | null; upstreamRemote: string | null; upstreamBranch: string | null };
const targetFor = (info: PushInfo, remote: string) => info.upstreamRemote === remote ? info.upstreamBranch ?? info.branch : info.branch;
export function configuredDestination(info: PushInfo) {
  return info.defaultRemote && info.defaultRemote === info.upstreamRemote && info.upstreamBranch && info.remotes.includes(info.defaultRemote)
    ? { remote: info.defaultRemote, branch: info.upstreamBranch } : null;
}

export default function PushButton({ count, repositoryPath, refreshRevision, onRefresh, setupOpen, onSetupChange, operation, busy, onBusyChange }: { count?: number; repositoryPath: string; refreshRevision: number; onRefresh: () => void; setupOpen: boolean; onSetupChange: (open: boolean) => void; operation: { current: boolean }; busy: boolean; onBusyChange: (busy: boolean) => void }) {
  const { t, message: localizeMessage } = useI18n();
  const pushId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const remoteSelect = useRef<HTMLSelectElement>(null);
  const setup = useRef<HTMLFormElement>(null);
  const request = useRef(0);
  const [info, setInfo] = useState<PushInfo | null>(null);
  const [remote, setRemote] = useState("");
  const [targetBranch, setTargetBranch] = useState("");
  const [setUpstream, setSetUpstream] = useState(false);
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const destination = info && configuredDestination(info);

  useEffect(() => {
    if (operation.current) return;
    let active = true;
    setLoading(true);
    invoke<PushInfo>("repository_push_info", { path: repositoryPath })
      .then((result) => { if (active && !operation.current) setInfo(result); })
      .catch(() => { if (active && !operation.current) setInfo(null); })
      .finally(() => { if (active && !operation.current) setLoading(false); });
    return () => { active = false; };
  }, [repositoryPath, refreshRevision]);
  useEffect(() => () => { ++request.current; }, []);
  useEffect(() => {
    if (!message) return;
    const timeout = window.setTimeout(() => setMessage(""), 6000);
    return () => window.clearTimeout(timeout);
  }, [message]);
  useEffect(() => { if (setupOpen) (remoteSelect.current ?? setup.current)?.focus(); }, [setupOpen]);

  function closeSetup() {
    onSetupChange(false);
    requestAnimationFrame(() => trigger.current?.focus());
  }

  async function send(source: PushInfo, selectedRemote: string, target: string, upstream: boolean) {
    setPending(true); setError(""); setMessage("");
    try {
      await invoke<void>("repository_push", { path: repositoryPath, branch: source.branch, remote: selectedRemote, targetBranch: target, setUpstream: upstream });
      setMessage(`Push completato: ${source.branch} → ${selectedRemote}/${target}`);
      closeSetup();
    } catch (cause) { setError(String(cause)); }
    finally { setPending(false); }
  }

  async function start(chooseDestination: boolean) {
    if (operation.current) return;
    operation.current = true;
    onBusyChange(true);
    const id = ++request.current;
    setError(""); setMessage(""); setLoading(true);
    try {
      const result = await invoke<PushInfo>("repository_push_info", { path: repositoryPath });
      if (id !== request.current) return;
      setInfo(result);
      const current = configuredDestination(result);
      // Se il branch o la destinazione sono cambiati, rendili visibili prima dell'invio.
      if (!chooseDestination && current && info?.branch === result.branch && destination?.remote === current.remote && destination.branch === current.branch) {
        await send(result, current.remote, current.branch, false);
      } else {
        const selected = result.defaultRemote ?? "";
        setRemote(selected); setTargetBranch(targetFor(result, selected)); setSetUpstream(!result.upstreamRemote);
        onSetupChange(true);
      }
    } catch (cause) { if (id === request.current) setError(String(cause)); }
    finally { operation.current = false; onBusyChange(false); if (id === request.current) { setLoading(false); onRefresh(); } }
  }

  return <div className={`push-control${info && !info.upstreamRemote ? " push-publish" : ""}`}>
    {!setupOpen && <>
      <button ref={trigger} type="button" className={`push-trigger${pending ? " push-pending" : ""}`} aria-label="Push" aria-busy={pending} title={destination ? t("Push verso {remote}/{branch}", { remote: destination.remote, branch: destination.branch }) : t("Scegli la destinazione del push")} disabled={loading || pending || busy} onClick={() => void start(false)}><Icon name={pending ? "refresh-cw" : "arrow-up-from-line"} /><span className="control-label">{pending ? "Push…" : info && !info.upstreamRemote ? t("Pubblica branch") : "Push"}</span>{!pending && count !== undefined && <span className="sync-count" aria-label={t("{count} commit da inviare", { count })}>{count}</span>}</button>
      <button type="button" className="icon-button push-options" aria-label={t("Destinazione push")} title={t("Scegli remote e branch")} disabled={loading || pending || busy} aria-expanded={setupOpen} aria-controls={`${pushId}-setup`} onClick={() => void start(true)}><Icon name="chevron-down" size={12} /></button>
    </>}
    {pending && <span className="sr-only" role="status">{t("Push in corso…")}</span>}
    {message && <ToastSlot><div className="push-feedback" role="status"><Icon name="circle-check" /><span>{localizeMessage(message)}</span><button className="icon-button" aria-label={t("Chiudi notifica push")} title={t("Chiudi notifica push")} onClick={() => setMessage("")}><Icon name="x" size={14} /></button></div></ToastSlot>}
    {error && <ToastSlot><div className="push-feedback push-failure" role="alert"><div><strong>{t("Push non completato")}</strong><p>{localizeMessage(error)}</p></div><button className="icon-button" aria-label={t("Chiudi errore push")} title={t("Chiudi errore push")} onClick={() => setError("")}><Icon name="x" size={14} /></button></div></ToastSlot>}
    {setupOpen && info && <form ref={setup} id={`${pushId}-setup`} className="push-setup" aria-label={t("Destinazione push")} aria-busy={pending} tabIndex={-1} onKeyDown={(event) => {
      event.stopPropagation();
      if (event.key === "Escape" && !operation.current) { event.preventDefault(); closeSetup(); }
    }} onSubmit={async (event) => {
      event.preventDefault();
      if (!remote || !targetBranch.trim() || loading || operation.current) return;
      operation.current = true;
      onBusyChange(true);
      try { await send(info, remote, targetBranch.trim(), setUpstream); }
      finally { operation.current = false; onBusyChange(false); onRefresh(); }
    }}>
      <span className="push-question">{t("Dove vuoi inviare")}{" "}<code>{info.branch}</code>?</span>
      {!info.remotes.length ? <span className="push-empty">{t("Nessun remote configurato. Aggiungi prima una destinazione al repository.")}</span> : <fieldset disabled={pending || busy}>
        <select ref={remoteSelect} id={`${pushId}-remote`} aria-label="Remote" value={remote} onChange={(event) => { setRemote(event.target.value); setTargetBranch(targetFor(info, event.target.value)); }}>{info.remotes.map((name) => <option key={name} value={name}>{name}</option>)}</select>
        <span aria-hidden="true">/</span>
        <input id={`${pushId}-branch`} aria-label={t("Branch di destinazione")} value={targetBranch} autoComplete="off" spellCheck={false} onChange={(event) => setTargetBranch(event.target.value)} />
        <label className="push-upstream" title={t("Usa questa destinazione per i prossimi push")}><input type="checkbox" checked={setUpstream} onChange={(event) => setSetUpstream(event.target.checked)} />{t("Imposta upstream")}</label>
      </fieldset>}
      <button className="primary" type="submit" disabled={pending || loading || busy || !remote || !targetBranch.trim()}>{pending ? t("Push in corso…") : t("Invia commit")}</button>
      <button type="button" disabled={pending} onClick={closeSetup}>{t("Annulla")}</button>
    </form>}
  </div>;
}
