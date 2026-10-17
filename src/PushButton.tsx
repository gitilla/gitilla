import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Icon } from "./WorkspaceControls";
import "./PushButton.css";

type PushInfo = { branch: string; remotes: string[]; defaultRemote: string | null; upstreamRemote: string | null; upstreamBranch: string | null };
const targetFor = (info: PushInfo, remote: string) => info.upstreamRemote === remote ? info.upstreamBranch ?? info.branch : info.branch;

export default function PushButton({ repositoryPath, onRefresh }: { repositoryPath: string; onRefresh: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef(0);
  const operation = useRef(false);
  const [info, setInfo] = useState<PushInfo | null>(null);
  const [remote, setRemote] = useState("");
  const [targetBranch, setTargetBranch] = useState("");
  const [setUpstream, setSetUpstream] = useState(false);
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!message) return;
    const timeout = window.setTimeout(() => setMessage(""), 6000);
    return () => window.clearTimeout(timeout);
  }, [message]);
  useEffect(() => () => { ++request.current; }, []);

  async function openPush() {
    if (dialog.current?.open || operation.current) return;
    const id = ++request.current;
    setInfo(null); setError(""); setMessage(""); setLoading(true);
    dialog.current?.showModal();
    try {
      const result = await invoke<PushInfo>("repository_push_info", { path: repositoryPath });
      if (id !== request.current) return;
      const selected = result.defaultRemote ?? "";
      setInfo(result); setRemote(selected); setTargetBranch(targetFor(result, selected));
      setSetUpstream(!result.upstreamRemote);
    } catch (cause) { if (id === request.current) setError(String(cause)); }
    finally { if (id === request.current) setLoading(false); }
  }

  return <div className="push-control">
    <button type="button" className="push-trigger" aria-label="Push" title="Invia i commit del branch corrente" disabled={loading || pending} onClick={() => void openPush()}><Icon name="arrow-up-from-line" /><span className="control-label">{pending ? "Push…" : "Push"}</span></button>
    {message && <div className="push-feedback" role="status"><Icon name="circle-check" /><span>{message}</span><button className="icon-button" aria-label="Chiudi notifica push" onClick={() => setMessage("")}><Icon name="x" size={14} /></button></div>}
    <dialog ref={dialog} className="push-dialog" aria-labelledby="push-title" aria-busy={loading || pending} onCancel={(event) => { if (operation.current) event.preventDefault(); }} onClose={() => { ++request.current; setLoading(false); }}>
      <header><h2 id="push-title"><Icon name="arrow-up-from-line" />Push</h2><button type="button" className="icon-button" aria-label="Chiudi push" disabled={pending} onClick={() => dialog.current?.close()}><Icon name="x" /></button></header>
      {loading && <p role="status">Lettura del branch e dei remote…</p>}
      {error && <div className="error" role="alert"><strong>Push non completato</strong><p>{error}</p></div>}
      {info && <form onSubmit={async (event) => {
        event.preventDefault();
        if (!remote || !targetBranch.trim() || loading || operation.current) return;
        operation.current = true; setPending(true); setError("");
        try {
          await invoke<void>("repository_push", { path: repositoryPath, branch: info.branch, remote, targetBranch: targetBranch.trim(), setUpstream });
          setMessage(`Push completato: ${info.branch} → ${remote}/${targetBranch.trim()}`);
          dialog.current?.close();
        } catch (cause) { setError(String(cause)); }
        finally { operation.current = false; setPending(false); onRefresh(); }
      }}>
        <p className="push-source">Branch locale <code>{info.branch}</code></p>
        {!info.remotes.length && <p className="push-empty">Nessun remote configurato. Aggiungi prima una destinazione remota al repository.</p>}
        <fieldset disabled={pending || !info.remotes.length}>
          <label htmlFor="push-remote">Remote<select id="push-remote" autoFocus value={remote} onChange={(event) => { setRemote(event.target.value); setTargetBranch(targetFor(info, event.target.value)); }}>{info.remotes.map((name) => <option key={name} value={name}>{name}</option>)}</select></label>
          <label htmlFor="push-branch">Branch di destinazione<input id="push-branch" value={targetBranch} autoComplete="off" spellCheck={false} onChange={(event) => setTargetBranch(event.target.value)} /></label>
          <label className="push-upstream"><input type="checkbox" checked={setUpstream} onChange={(event) => setSetUpstream(event.target.checked)} />Imposta come upstream di questo branch</label>
          {pending && <p className="push-progress" role="status">Invio dei commit a {remote}…</p>}
        </fieldset>
        <footer><button type="button" disabled={pending} onClick={() => dialog.current?.close()}>Annulla</button><button className="primary" type="submit" disabled={pending || loading || !remote || !targetBranch.trim()}>{pending ? "Push in corso…" : "Invia commit"}</button></footer>
      </form>}
    </dialog>
  </div>;
}
