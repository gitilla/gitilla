import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import CopyButton from "./CopyButton";
import { normalizeInstance } from "./gitlab";
import type { ReactNode } from "react";
import type { PipelineProvider, UnifiedRemote } from "./PipelineShared";

const providerFields = {
  github: {
    label: "githubSettings.instanceUrl",
    placeholder: "https://github.com",
    hint: "pipelines.enterpriseHintGithub",
    connecting: "githubSettings.connecting",
    submit: "githubSettings.verifyAndConnect",
  },
  gitlab: {
    label: "gitlabSettings.instanceUrl",
    placeholder: "https://gitlab.com",
    hint: "pipelines.enterpriseHintGitlab",
    connecting: "gitlabSettings.connecting",
    submit: "gitlabSettings.verifyAndConnect",
  },
  forgejo: {
    label: "forgejoSettings.instanceUrl",
    placeholder: "https://forgejo.example.com",
    hint: "forgejoSettings.instanceHint",
    connecting: "forgejoSettings.connecting",
    submit: "forgejoSettings.verifyAndConnect",
  },
} as const;

type PipelineConnectFormProps = {
  activeRemote?: UnifiedRemote;
  primaryRawRemote: Pick<UnifiedRemote, "host" | "name" | "project"> | null;
  unifiedRemotes: UnifiedRemote[];
  connectProvider: PipelineProvider;
  connectBusy: boolean;
  connectUrl: string;
  connectToken: string;
  connectError: string | null;
  onProviderChange: (provider: PipelineProvider) => void;
  onUrlChange: (value: string) => void;
  onTokenChange: (value: string) => void;
  onRemoteChange: (value: string) => void;
  onConnect: () => void;
  onSettings: () => void;
  children: ReactNode;
};

export function PipelineConnectForm({
  activeRemote,
  primaryRawRemote,
  unifiedRemotes,
  connectProvider,
  connectBusy,
  connectUrl,
  connectToken,
  connectError,
  onProviderChange,
  onUrlChange,
  onTokenChange,
  onRemoteChange,
  onConnect,
  onSettings,
  children,
}: PipelineConnectFormProps) {
  const { t } = useI18n();
  const fields = providerFields[connectProvider === "bitbucket" ? "gitlab" : connectProvider];
  const detectedProvider = activeRemote?.provider;
  const connectLoginCommand = (() => {
    if (connectProvider === "forgejo") return "";
    try {
      const url = new URL(normalizeInstance(connectUrl));
      if (connectProvider === "github") return `gh auth login --hostname '${url.hostname}' --web`;
      return `glab auth login --hostname '${url.hostname}' --web${url.port ? ` --api-host '${url.host}' --api-protocol https` : ""}`;
    } catch {
      return "";
    }
  })();

  return (
    <div className="pipelines-empty-stage">
      <form
        className="pipelines-connect-card"
        onSubmit={(event) => {
          event.preventDefault();
          onConnect();
        }}
      >
        <div className="pipelines-connect-head">
          <span className="dialog-glyph">
            <Icon name="workflow" size={16} />
          </span>
          <div>
            <h3>{t("pipelines.connectProviderTitle")}</h3>
            {activeRemote ? (
              <p className="pipelines-connect-meta">
                <code>{activeRemote.name}</code>
                <span>·</span>
                <code>
                  {activeRemote.host}/{activeRemote.project}
                </code>
              </p>
            ) : primaryRawRemote ? (
              <p className="pipelines-connect-meta">
                <code>{primaryRawRemote.name}</code>
                <span>·</span>
                <code>
                  {primaryRawRemote.host}/{primaryRawRemote.project}
                </code>
              </p>
            ) : (
              <p>{t("pipelines.connectProviderHint")}</p>
            )}
          </div>
        </div>
        <div
          className="dialog-segments pipelines-connect-segments"
          role="group"
          aria-label={t("settings.pipelines.provider")}
        >
          <button
            type="button"
            aria-pressed={connectProvider === "github"}
            disabled={connectBusy}
            onClick={() => onProviderChange("github")}
          >
            <span>GitHub</span>
            {detectedProvider === "github" && (
              <span className="pipelines-detected-pill">{t("pipelines.detected")}</span>
            )}
          </button>
          <button
            type="button"
            aria-pressed={connectProvider === "gitlab"}
            disabled={connectBusy}
            onClick={() => onProviderChange("gitlab")}
          >
            <span>GitLab</span>
            {detectedProvider === "gitlab" && (
              <span className="pipelines-detected-pill">{t("pipelines.detected")}</span>
            )}
          </button>
          <button
            type="button"
            aria-pressed={connectProvider === "forgejo"}
            disabled={connectBusy}
            onClick={() => onProviderChange("forgejo")}
          >
            <span>Forgejo / Gitea</span>
            {detectedProvider === "forgejo" && (
              <span className="pipelines-detected-pill">{t("pipelines.detected")}</span>
            )}
          </button>
        </div>
        <label className="pipelines-connect-field">
          <span>{t(fields.label)}</span>
          <input
            type="url"
            required
            disabled={connectBusy}
            value={connectUrl}
            placeholder={fields.placeholder}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => onUrlChange(event.target.value)}
          />
          <small>{t(fields.hint)} </small>
        </label>
        {connectProvider === "forgejo" ? (
          <label className="pipelines-connect-field">
            <span>{t("forgejoSettings.tokenLabel")}</span>
            <input
              type="password"
              required
              disabled={connectBusy}
              value={connectToken}
              placeholder={t("forgejoSettings.tokenPlaceholder")}
              autoComplete="new-password"
              spellCheck={false}
              onChange={(event) => onTokenChange(event.target.value)}
            />
            <small>{t("forgejoSettings.tokenHint")}</small>
          </label>
        ) : (
          <>
            <p className="pipelines-connect-hint">
              {t(
                connectProvider === "github"
                  ? "pipelines.connectHintGithub"
                  : "pipelines.connectHintGitlab",
              )}
            </p>
            {connectLoginCommand && (
              <div className="gitlab-login-command">
                <code>{connectLoginCommand}</code>
                <CopyButton
                  value={connectLoginCommand}
                  label={t(
                    connectProvider === "github"
                      ? "githubSettings.copyLoginCommand"
                      : "gitlabSettings.copyLoginCommand",
                  )}
                />
              </div>
            )}
          </>
        )}
        {connectError && (
          <p className="gitlab-error pipelines-connect-error" role="alert">
            {t(connectError)}
          </p>
        )}
        <div className="pipelines-connect-actions">
          <button type="submit" className="primary" disabled={connectBusy}>
            {t(connectBusy ? fields.connecting : fields.submit)}
          </button>
          <button type="button" disabled={connectBusy} onClick={onSettings}>
            {t("settings.pipelines.manage")}
          </button>
        </div>
        {unifiedRemotes.length > 1 && (
          <label className="pipelines-connect-switch">
            <span>{t("pipelines.remote")}</span>
            <select
              aria-label={t("pipelines.remote")}
              value={activeRemote ? `${activeRemote.provider}:${activeRemote.name}` : ""}
              onChange={(event) => onRemoteChange(event.target.value)}
            >
              {!activeRemote && (
                <option value="" disabled>
                  {t("pipelines.chooseRemote")}
                </option>
              )}
              {unifiedRemotes.map((r) => (
                <option key={`${r.provider}:${r.name}`} value={`${r.provider}:${r.name}`}>
                  {r.name} · {r.host}/{r.project} (
                  {r.provider === "github"
                    ? "GitHub"
                    : r.provider === "forgejo"
                      ? "Forgejo"
                      : "GitLab"}
                  )
                </option>
              ))}
            </select>
          </label>
        )}
        {children}
      </form>
    </div>
  );
}
