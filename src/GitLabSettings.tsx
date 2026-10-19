import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { gitLabError, normalizeInstance, type GitLabUser } from "./gitlab";
import { updateGitLabPreferences, useGitLabPreferences } from "./gitlabPreferences";
import CopyButton from "./CopyButton";
import { Icon } from "./WorkspaceControls";
import "./GitLab.css";

export default function GitLabSettings() {
  const { t } = useI18n();
  const { connections } = useGitLabPreferences();
  const [instance, setInstance] = useState("https://gitlab.com");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  let login = "";
  try { const url = new URL(normalizeInstance(instance)); login = `glab auth login --hostname '${url.hostname}' --web${url.port ? ` --api-host '${url.host}' --api-protocol https` : ""}`; } catch { /* The form explains invalid instance URLs. */ }
  async function verify(raw: string) {
    if (busy) return;
    let url: string;
    try { url = normalizeInstance(raw); } catch { setFeedback({ error: true, text: "gitlab.error.invalid_instance" }); return; }
    setBusy(true); setFeedback(null);
    try {
      const user = await invoke<GitLabUser>("gitlab_connection", { instance: url });
      updateGitLabPreferences((value) => ({ ...value, connections: [...value.connections.filter((c) => c.instance !== url), { instance: url, ...user }] }));
      if (mounted.current) setFeedback({ error: false, text: "Connessione GitLab verificata." });
    } catch (error) { if (mounted.current) setFeedback({ error: true, text: `gitlab.error.${gitLabError(error).code}` }); }
    finally { if (mounted.current) setBusy(false); }
  }
  function disconnect(url: string) {
    try {
      updateGitLabPreferences((value) => ({ ...value, connections: value.connections.filter((c) => c.instance !== url) }));
      setFeedback({ error: false, text: "GitLab scollegato." });
    } catch { setFeedback({ error: true, text: "gitlab.error.storage" }); }
  }
  return <div className="gitlab-settings">
    <div className="settings-page-heading"><h3>GitLab</h3><p>{t("Collega GitLab.com o la tua istanza aziendale per gestire le pipeline.")}</p></div>
    <p>{t("Gitilla usa l’accesso gestito da GitLab CLI (glab): legge il token da glab e lo tiene solo in memoria, senza salvarlo. Installa glab e accedi una volta dal terminale.")}</p>
    <form onSubmit={(event) => { event.preventDefault(); void verify(instance); }}>
      <fieldset disabled={busy}>
        <label>{t("URL istanza HTTPS")}<input type="url" required value={instance} onChange={(event) => setInstance(event.target.value)} placeholder="https://gitlab.example.com" autoComplete="off" /></label>
        {login && <div className="gitlab-login-command"><code>{login}</code><CopyButton value={login} label={t("Copia comando di accesso glab")} /></div>}
        <p>{t("Esegui il comando nel terminale e completa l’accesso nel browser, poi verifica qui la connessione.")}</p>
        <button type="submit" className="primary">{t(busy ? "Connessione…" : "Verifica e collega glab")}</button>
      </fieldset>
    </form>
    {feedback && <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "gitlab-error" : "gitlab-feedback"}>{t(feedback.text)}</p>}
    <p>{t("Scollegare un’istanza da Gitilla non modifica l’accesso usato da glab nelle altre applicazioni.")}</p>
    <div className="gitlab-connections">{connections.map((connection) => <div className="gitlab-connection" key={connection.instance}>
      <Icon name="workflow" /><div><strong>{connection.instance}</strong><small>{connection.name} · @{connection.username}</small></div>
      <button type="button" disabled={busy} onClick={() => { setInstance(connection.instance); }}>{t("Configura accesso glab")}</button>
      <button type="button" disabled={busy} onClick={() => void verify(connection.instance)}>{t("Verifica")}</button>
      <button type="button" disabled={busy} onClick={() => disconnect(connection.instance)}>{t("Scollega")}</button>
    </div>)}</div>
  </div>;
}
