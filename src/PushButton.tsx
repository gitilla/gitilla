import { useI18n } from "./i18n";
import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Icon } from "./WorkspaceControls";
import { showToast } from "./Toasts";
import { gitPreferences } from "./gitPreferences";
import "./RepositoryDialogs.css";
import "./PushButton.css";

type PushInfo = { branch: string; remotes: string[]; defaultRemote: string | null; upstreamRemote: string | null; upstreamBranch: string | null };
const targetFor = (info: PushInfo, remote: string) => info.upstreamRemote === remote ? info.upstreamBranch ?? info.branch : info.branch;
export function configuredDestination(info: PushInfo) {
  return info.defaultRemote && info.defaultRemote === info.upstreamRemote && info.upstreamBranch && info.remotes.includes(info.defaultRemote)
    ? { remote: info.defaultRemote, branch: info.upstreamBranch } : null;
}

type ForcePush = { source: PushInfo; remote: string; target: string; upstream: boolean; expected: string; lost: number };
// Porcelain status flags are not translated, so a rejected update is recognisable in any locale.
const nonFastForward = /\[rejected\] \(non-fast-forward\)/;

function ForcePushDialog({ request, busy, onConfirm, onClose }: { request: ForcePush; busy: boolean; onConfirm: () => void; onClose: () => void }) {
  const { t } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const destination = `${request.remote}/${request.target}`;
  useEffect(() => { const element = dialog.current!; const previous = document.activeElement as HTMLElement | null; element.showModal(); return () => { element.close(); if (previous?.isConnected) previous.focus(); }; }, []);
  return <dialog ref={dialog} className="git-dialog" aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }} onKeyDown={(event) => event.stopPropagation()}>
    <form aria-busy={busy} onSubmit={(event) => { event.preventDefault(); if (!busy) onConfirm(); }}>
      <header className="dialog-header"><span className="dialog-glyph"><Icon name="arrow-up-from-line" size={14} /></span><div>
        <h2 id={titleId}>{t("push.force.title")}</h2>
        <p>{t("push.force.rejected", { destination })}</p>
      </div></header>
      <fieldset disabled={busy}>
        <p className="dialog-note is-danger"><Icon name="info" size={14} />{request.lost === 1 ? t("push.force.lostOne", { destination, branch: request.source.branch }) : request.lost > 1 ? t("push.force.lostMany", { count: request.lost, destination, branch: request.source.branch }) : t("push.force.replaces", { destination, branch: request.source.branch })}</p>
        <p className="dialog-note"><Icon name="info" size={14} />{t("push.force.leaseNote", { destination })}</p>
        <footer><span className="dialog-spacer" /><button type="button" autoFocus onClick={onClose}>{t("common.cancel")}</button><button className="dialog-danger">{busy ? t("common.pleaseWait") : t("push.force.confirm")}</button></footer>
      </fieldset>
    </form>
  </dialog>;
}

export default function PushButton({ count, repositoryPath, refreshRevision, onRefresh, setupOpen, onSetupChange, operation, busy, onBusyChange }: { count?: number; repositoryPath: string; refreshRevision: number; onRefresh: () => void; setupOpen: boolean; onSetupChange: (open: boolean) => void; operation: { current: boolean }; busy: boolean; onBusyChange: (busy: boolean) => void }) {
  const { t } = useI18n();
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
  const [forcePush, setForcePush] = useState<ForcePush | null>(null);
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

  useEffect(() => { if (message) { showToast({ text: message }); setMessage(""); } }, [message]);
  useEffect(() => { if (error) { showToast({ error: true, title: t("push.failed"), text: error }); setError(""); } }, [error, t]);
  async function send(source: PushInfo, selectedRemote: string, target: string, upstream: boolean) {
    setPending(true); setError(""); setMessage("");
    try {
      await invoke<void>("repository_push", { path: repositoryPath, branch: source.branch, remote: selectedRemote, targetBranch: target, setUpstream: upstream, skipHooks: gitPreferences().skipHooks });
      setMessage(`Push completato: ${source.branch} → ${selectedRemote}/${target}`);
      closeSetup();
    } catch (cause) {
      const text = String(cause);
      const preview = nonFastForward.test(text) ? await invoke<{ expected: string | null; lost: number }>("repository_force_push_preview", { path: repositoryPath, remote: selectedRemote, targetBranch: target }).catch(() => null) : null;
      // Without a fetched remote-tracking branch the lease has nothing to protect, so only report the rejection.
      if (preview?.expected) setForcePush({ source, remote: selectedRemote, target, upstream, expected: preview.expected, lost: preview.lost });
      else setError(text);
    }
    finally { setPending(false); }
  }

  async function confirmForcePush(request: ForcePush) {
    if (operation.current) return;
    operation.current = true;
    onBusyChange(true); setPending(true);
    try {
      await invoke<void>("repository_force_push", { path: repositoryPath, branch: request.source.branch, remote: request.remote, targetBranch: request.target, setUpstream: request.upstream, expected: request.expected, confirmed: true, skipHooks: gitPreferences().skipHooks });
      setMessage(t("push.force.completed", { branch: request.source.branch, remote: request.remote, target: request.target }));
      closeSetup();
    } catch (cause) { setError(String(cause)); }
    finally { setForcePush(null); setPending(false); operation.current = false; onBusyChange(false); onRefresh(); }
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
      // If the branch or destination changed, make it visible before pushing.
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
      <button ref={trigger} type="button" className={`push-trigger${pending ? " push-pending" : ""}`} aria-label={count ? `${t("push.title")} · ${t("push.commitsToPush", { count })}` : t("push.title")} aria-busy={pending} title={destination ? t("push.toRemoteBranch", { remote: destination.remote, branch: destination.branch }) : t("push.chooseDestination")} disabled={loading || pending || busy} onClick={() => void start(false)}><span className="sync-glyph"><Icon name={pending ? "refresh-cw" : "arrow-up-from-line"} />{!pending && !!count && <span className="sync-count">{count > 99 ? "99+" : count}</span>}</span><span className="control-label">{pending ? "Push…" : info && !info.upstreamRemote ? t("push.publishBranch") : "Push"}</span></button>
      <button type="button" className="icon-button push-options" aria-label={t("push.destination")} title={t("push.chooseRemoteAndBranch")} disabled={loading || pending || busy} aria-expanded={setupOpen} aria-controls={`${pushId}-setup`} onClick={() => void start(true)}><Icon name="chevron-down" size={12} /></button>
    </>}
    {pending && <span className="sr-only" role="status">{t("push.pushing")}</span>}
    {setupOpen && info && <form ref={setup} id={`${pushId}-setup`} className="push-setup" aria-label={t("push.destination")} aria-busy={pending} tabIndex={-1} onKeyDown={(event) => {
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
      <span className="push-question">{t("push.whereTo")}{" "}<code>{info.branch}</code>?</span>
      {!info.remotes.length ? <span className="push-empty">{t("push.error.noRemotes")}</span> : <fieldset disabled={pending || busy}>
        <select ref={remoteSelect} id={`${pushId}-remote`} aria-label="Remote" value={remote} onChange={(event) => { setRemote(event.target.value); setTargetBranch(targetFor(info, event.target.value)); }}>{info.remotes.map((name) => <option key={name} value={name}>{name}</option>)}</select>
        <span aria-hidden="true">/</span>
        <input id={`${pushId}-branch`} aria-label={t("push.targetBranch")} value={targetBranch} autoComplete="off" spellCheck={false} onChange={(event) => setTargetBranch(event.target.value)} />
        <label className="push-upstream" title={t("push.rememberDestination")}><input type="checkbox" checked={setUpstream} onChange={(event) => setSetUpstream(event.target.checked)} />{t("push.setUpstream")}</label>
      </fieldset>}
      <button className="primary" type="submit" disabled={pending || loading || busy || !remote || !targetBranch.trim()}>{pending ? t("push.pushing") : t("push.pushCommits")}</button>
      <button type="button" disabled={pending} onClick={closeSetup}>{t("common.cancel")}</button>
    </form>}
    {forcePush && <ForcePushDialog request={forcePush} busy={pending} onClose={() => setForcePush(null)} onConfirm={() => void confirmForcePush(forcePush)} />}
  </div>;
}
