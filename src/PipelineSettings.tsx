import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { normalizeInstance } from "./gitlab";
import { gitHubError, type GitHubUser } from "./github";
import { forgejoError, normalizeForgejoInstance, type ForgejoUser } from "./forgejo";
import { bitbucketError, bitbucketInstance, inOrder, type BitbucketUser } from "./bitbucket";
import { setBitbucketAccount, useBitbucketAccount } from "./bitbucketPreferences";
import { updateGitHubPreferences, useGitHubPreferences } from "./githubPreferences";
import { useGitLabPreferences } from "./gitlabPreferences";
import { updateForgejoPreferences, useForgejoPreferences } from "./forgejoPreferences";
import GitLabSettings from "./GitLabSettings";
import CopyButton from "./CopyButton";
import { Icon } from "./WorkspaceControls";
import "./GitLab.css";

export type PipelineProviderTab = "github" | "gitlab" | "forgejo" | "bitbucket";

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
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  let login = "";
  try {
    const url = new URL(normalizeInstance(instance));
    login = `gh auth login --hostname '${url.hostname}' --web`;
  } catch {
    /* The form explains invalid instance URLs. */
  }

  async function verify(raw: string) {
    if (busy) return;
    let url: string;
    try {
      url = normalizeInstance(raw);
    } catch {
      setFeedback({ error: true, text: "github.error.invalid_instance" });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const user = await invoke<GitHubUser>("github_connection", { instance: url });
      updateGitHubPreferences((value) => ({
        ...value,
        connections: [
          ...value.connections.filter((c) => c.instance !== url),
          { instance: url, ...user },
        ],
      }));
      if (mounted.current) setFeedback({ error: false, text: "githubSettings.verified" });
    } catch (error) {
      if (mounted.current)
        setFeedback({ error: true, text: `github.error.${gitHubError(error).code}` });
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

  return (
    <>
      <p>{t("githubSettings.ghLoginExplanation")}</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void verify(instance);
        }}
      >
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
        <p
          role={feedback.error ? "alert" : "status"}
          className={feedback.error ? "gitlab-error" : "gitlab-feedback"}
        >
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
              <small>
                {connection.name} · @{connection.username}
              </small>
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
    </>
  );
}

function ForgejoSettingsPanel() {
  const { t } = useI18n();
  const { connections } = useForgejoPreferences();
  const [instance, setInstance] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function connect(rawInstance: string, rawToken: string) {
    if (busy) return;
    let url: string;
    try {
      url = normalizeForgejoInstance(rawInstance);
    } catch {
      setFeedback({ error: true, text: "forgejo.error.invalid_instance" });
      return;
    }
    if (!rawToken.trim()) {
      setFeedback({ error: true, text: "forgejo.error.invalid_token" });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const user = await invoke<ForgejoUser>("forgejo_connect", {
        instance: url,
        token: rawToken.trim(),
      });
      updateForgejoPreferences((value) => ({
        ...value,
        connections: [
          ...value.connections.filter((c) => c.instance !== url),
          { instance: url, ...user },
        ],
      }));
      if (mounted.current) {
        setToken("");
        setFeedback({ error: false, text: "forgejoSettings.verified" });
      }
    } catch (error) {
      if (mounted.current)
        setFeedback({ error: true, text: `forgejo.error.${forgejoError(error).code}` });
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function verify(rawInstance: string) {
    if (busy) return;
    let url: string;
    try {
      url = normalizeForgejoInstance(rawInstance);
    } catch {
      setFeedback({ error: true, text: "forgejo.error.invalid_instance" });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const user = await invoke<ForgejoUser>("forgejo_verify", { instance: url });
      updateForgejoPreferences((value) => ({
        ...value,
        connections: [
          ...value.connections.filter((c) => c.instance !== url),
          { instance: url, ...user },
        ],
      }));
      if (mounted.current) setFeedback({ error: false, text: "forgejoSettings.verified" });
    } catch (error) {
      if (mounted.current)
        setFeedback({ error: true, text: `forgejo.error.${forgejoError(error).code}` });
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function disconnect(url: string) {
    if (busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      await invoke("forgejo_disconnect", { instance: url });
      updateForgejoPreferences((value) => ({
        ...value,
        connections: value.connections.filter((c) => c.instance !== url),
      }));
      if (mounted.current) setFeedback({ error: false, text: "forgejoSettings.disconnected" });
    } catch (error) {
      if (mounted.current)
        setFeedback({ error: true, text: `forgejo.error.${forgejoError(error).code}` });
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <>
      <p>{t("forgejoSettings.explanation")}</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void connect(instance, token);
        }}
      >
        <fieldset disabled={busy}>
          <label>
            {t("forgejoSettings.instanceUrl")}
            <input
              type="url"
              required
              value={instance}
              onChange={(event) => setInstance(event.target.value)}
              placeholder="https://forgejo.example.com"
              autoComplete="off"
            />
            <small>{t("forgejoSettings.instanceHint")}</small>
          </label>
          <label>
            {t("forgejoSettings.tokenLabel")}
            <input
              type="password"
              required
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder={t("forgejoSettings.tokenPlaceholder")}
              autoComplete="new-password"
              spellCheck={false}
            />
            <small>{t("forgejoSettings.tokenHint")}</small>
          </label>
          <button type="submit" className="primary">
            {t(busy ? "forgejoSettings.connecting" : "forgejoSettings.verifyAndConnect")}
          </button>
        </fieldset>
      </form>
      {feedback && (
        <p
          role={feedback.error ? "alert" : "status"}
          className={feedback.error ? "gitlab-error" : "gitlab-feedback"}
        >
          {t(feedback.text)}
        </p>
      )}
      <p>{t("forgejoSettings.keychainNote")}</p>
      <div className="gitlab-connections">
        {connections.map((connection) => (
          <div className="gitlab-connection" key={connection.instance}>
            <Icon name="workflow" />
            <div>
              <strong>{connection.instance}</strong>
              <small>
                {connection.name} · @{connection.username}
              </small>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setInstance(connection.instance.replace(/\/+$/, ""));
                setToken("");
              }}
            >
              {t("forgejoSettings.updateToken")}
            </button>
            <button type="button" disabled={busy} onClick={() => void verify(connection.instance)}>
              {t("forgejoSettings.verify")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void disconnect(connection.instance)}
            >
              {t("forgejoSettings.disconnect")}
            </button>
          </div>
        ))}
      </div>
    </>
  );
}

function BitbucketSettingsPanel() {
  const { t } = useI18n();
  const account = useBitbucketAccount();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);

  async function run(action: () => Promise<void>, done: string) {
    if (busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      await inOrder(action);
      setFeedback({ error: false, text: done });
    } catch (error) {
      setFeedback({ error: true, text: `bitbucket.error.${bitbucketError(error).code}` });
    } finally {
      setBusy(false);
    }
  }
  const connect = () =>
    run(async () => {
      const user = await invoke<BitbucketUser>("bitbucket_connect", { token: token.trim() });
      setToken("");
      setBitbucketAccount(user);
    }, "bitbucketSettings.verified");
  const disconnect = () =>
    run(async () => {
      await invoke("bitbucket_disconnect");
      setToken("");
      setBitbucketAccount(null);
    }, "bitbucketSettings.disconnected");

  return (
    <>
      <p>{t("bitbucketSettings.explanation")}</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void connect();
        }}
      >
        <fieldset disabled={busy}>
          <label>
            {t("bitbucketSettings.tokenLabel")}
            <input
              type="password"
              required
              value={token}
              onChange={(event) => setToken(event.target.value)}
              autoComplete="new-password"
              spellCheck={false}
            />
            <small>{t("bitbucketSettings.tokenHint")}</small>
          </label>
          <button type="submit" className="primary">
            {t(busy ? "forgejoSettings.connecting" : "forgejoSettings.verifyAndConnect")}
          </button>
        </fieldset>
      </form>
      {feedback && (
        <p
          role={feedback.error ? "alert" : "status"}
          className={feedback.error ? "gitlab-error" : "gitlab-feedback"}
        >
          {t(feedback.text)}
        </p>
      )}
      <p>{t("bitbucketSettings.keychainNote")}</p>
      {account && (
        <div className="gitlab-connections">
          <div className="gitlab-connection">
            <Icon name="git-pull-request" />
            <div>
              <strong>{bitbucketInstance}</strong>
              <small>
                {account.name} · @{account.username}
              </small>
            </div>
            <button type="button" disabled={busy} onClick={() => void disconnect()}>
              {t("forgejoSettings.disconnect")}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

export default function PipelineSettings() {
  const { t } = useI18n();
  const { connections: ghConnections } = useGitHubPreferences();
  const { connections: glConnections } = useGitLabPreferences();
  const { connections: fjConnections } = useForgejoPreferences();
  const bbAccount = useBitbucketAccount();
  const [provider, setProvider] = useState<PipelineProviderTab>(() => {
    if (preferredProvider) {
      const picked = preferredProvider;
      preferredProvider = null;
      return picked;
    }
    if (ghConnections.length > 0) return "github";
    if (glConnections.length > 0) return "gitlab";
    if (fjConnections.length > 0) return "forgejo";
    if (bbAccount) return "bitbucket";
    return "github";
  });

  return (
    <div className="gitlab-settings">
      <div className="settings-page-heading">
        <h3>{t("settings.pipelines.label")}</h3>
        <p>{t("settings.pipelines.description")}</p>
      </div>
      <div
        className="dialog-segments pipeline-provider-segments"
        role="group"
        aria-label={t("settings.pipelines.provider")}
      >
        <button
          type="button"
          aria-pressed={provider === "github"}
          onClick={() => setProvider("github")}
        >
          <span>GitHub</span>
          {ghConnections.length > 0 && (
            <span className="pipeline-provider-dot" aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          aria-pressed={provider === "gitlab"}
          onClick={() => setProvider("gitlab")}
        >
          <span>GitLab</span>
          {glConnections.length > 0 && (
            <span className="pipeline-provider-dot" aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          aria-pressed={provider === "forgejo"}
          onClick={() => setProvider("forgejo")}
        >
          <span>Forgejo / Gitea</span>
          {fjConnections.length > 0 && (
            <span className="pipeline-provider-dot" aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          aria-pressed={provider === "bitbucket"}
          onClick={() => setProvider("bitbucket")}
        >
          <span>Bitbucket</span>
          {bbAccount && <span className="pipeline-provider-dot" aria-hidden="true" />}
        </button>
      </div>
      {provider === "github" ? (
        <GitHubSettingsPanel />
      ) : provider === "forgejo" ? (
        <ForgejoSettingsPanel />
      ) : provider === "bitbucket" ? (
        <BitbucketSettingsPanel />
      ) : (
        <GitLabSettings embedded />
      )}
    </div>
  );
}
