import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { normalizeInstance } from "./gitlab";
import { gitHubError, type GitHubUser } from "./github";
import { updateGitHubPreferences, useGitHubPreferences } from "./githubPreferences";
import { useGitLabPreferences } from "./gitlabPreferences";
import GitLabSettings from "./GitLabSettings";
import CopyButton from "./CopyButton";
import { Icon } from "./WorkspaceControls";
import "./GitLab.css";

export type PipelineProviderTab = "github" | "gitlab";

let preferredProvider: PipelineProviderTab | null = null;
export function setPreferredPipelineSettingsProvider(provider: PipelineProviderTab) {
  preferredProvider = provider;
}

function GitHubSettingsPanel() {
  const { t } = useI18n();
  const { connections } = useGitHubPreferences();
  const [instance, setInstance] = useState("https://github.com");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  let login = "";
  try {
    const url = new URL(normalizeInstance(instance));
    login = `gh auth login --hostname '${url.hostname}' --web`;
  } catch { /* The form explains invalid instance URLs. */ }

  async function verify(raw: string) {
    if (busy) return;
    let url: string;
    try { url = normalizeInstance(raw); } catch { setFeedback({ error: true, text: "github.error.invalid_instance" }); return; }
    setBusy(true); setFeedback(null);
    try {
      const user = await invoke<GitHubUser>("github_connection", { instance: url });
      updateGitHubPreferences((value) => ({
        ...value,
        connections: [...value.connections.filter((c) => c.instance !== url), { instance: url, ...user }],
      }));
      if (mounted.current) setFeedback({ error: false, text: "githubSettings.verified" });
    } catch (error) {
      if (mounted.current) setFeedback({ error: true, text: `github.error.${gitHubError(error).code}` });
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  function disconnect(url: string) {
    try {
      updateGitHubPreferences((value) => ({
        ...value,
        connections: value.connections.filter((c) => c.instance !== url),
      }));
      setFeedback({ error: false, text: "githubSettings.disconnected" });
    } catch {
      setFeedback({ error: true, text: "github.error.storage" });
    }
  }

  return <>
    <p>{t("githubSettings.ghLoginExplanation")}</p>
    <form onSubmit={(event) => { event.preventDefault(); void verify(instance); }}>
      <fieldset disabled={busy}>
        <label>
          {t("githubSettings.instanceUrl")}
          <input
            type="url"
            required
            value={instance}
            onChange={(event) => setInstance(event.target.value)}
            placeholder="https://github.com"
            autoComplete="off"
          />
          <small>{t("pipelines.enterpriseHintGithub")}</small>
        </label>
        {login && (
          <div className="gitlab-login-command">
            <code>{login}</code>
            <CopyButton value={login} label={t("githubSettings.copyLoginCommand")} />
          </div>
        )}
        <p>{t("githubSettings.loginInstructions")}</p>
        <button type="submit" className="primary">
          {t(busy ? "githubSettings.connecting" : "githubSettings.verifyAndConnect")}
        </button>
      </fieldset>
    </form>
    {feedback && (
      <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "gitlab-error" : "gitlab-feedback"}>
        {t(feedback.text)}
      </p>
    )}
    <p>{t("githubSettings.disconnectHint")}</p>
    <div className="gitlab-connections">
      {connections.map((connection) => (
        <div className="gitlab-connection" key={connection.instance}>
          <Icon name="workflow" />
          <div>
            <strong>{connection.instance}</strong>
            <small>{connection.name} · @{connection.username}</small>
          </div>
          <button type="button" disabled={busy} onClick={() => setInstance(connection.instance)}>
            {t("githubSettings.configureLogin")}
          </button>
          <button type="button" disabled={busy} onClick={() => void verify(connection.instance)}>
            {t("githubSettings.verify")}
          </button>
          <button type="button" disabled={busy} onClick={() => disconnect(connection.instance)}>
            {t("githubSettings.disconnect")}
          </button>
        </div>
      ))}
    </div>
  </>;
}

export default function PipelineSettings() {
  const { t } = useI18n();
  const { connections: ghConnections } = useGitHubPreferences();
  const { connections: glConnections } = useGitLabPreferences();
  const [provider, setProvider] = useState<PipelineProviderTab>(() => {
    if (preferredProvider) {
      const picked = preferredProvider;
      preferredProvider = null;
      return picked;
    }
    return ghConnections.length > 0 || glConnections.length === 0 ? "github" : "gitlab";
  });

  return (
    <div className="gitlab-settings">
      <div className="settings-page-heading">
        <h3>{t("settings.pipelines.label")}</h3>
        <p>{t("settings.pipelines.description")}</p>
      </div>
      <div className="dialog-segments pipeline-provider-segments" role="group" aria-label={t("settings.pipelines.provider")}>
        <button type="button" aria-pressed={provider === "github"} onClick={() => setProvider("github")}>
          <span>GitHub</span>
          {ghConnections.length > 0 && <span className="pipeline-provider-dot" aria-hidden="true" />}
        </button>
        <button type="button" aria-pressed={provider === "gitlab"} onClick={() => setProvider("gitlab")}>
          <span>GitLab</span>
          {glConnections.length > 0 && <span className="pipeline-provider-dot" aria-hidden="true" />}
        </button>
      </div>
      {provider === "github" ? <GitHubSettingsPanel /> : <GitLabSettings embedded />}
    </div>
  );
}
