import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  isActiveGitAccount,
  sshAgentKeyLabel,
  type GitAccount,
  type RepositoryGitAccount,
  type SshAgentKey,
  type SshAgentKeys,
} from "./gitAccounts";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import "./GitAccountSettings.css";
import AccountAvatar from "./AccountAvatar";

export default function GitAccountSettings({
  accounts,
  current,
  onChange,
}: {
  accounts: GitAccount[];
  current: RepositoryGitAccount | null;
  onChange: (accounts: GitAccount[]) => void;
}) {
  const { t, language, message } = useI18n();
  const [draft, setDraft] = useState<GitAccount | null>(null);
  const [error, setError] = useState("");
  const [agentKeys, setAgentKeys] = useState<SshAgentKey[] | null>(null);
  const [agentError, setAgentError] = useState("");
  const [agentsLeft, setAgentsLeft] = useState<"" | "waiting" | "silent">("");
  const [agentRequest, setAgentRequest] = useState(0);
  const usesAgent = !!draft?.sshAgent;
  useEffect(() => {
    if (!usesAgent) return;
    let active = true;
    // The keys found right away can be chosen while the slower agents are still waited for.
    async function load() {
      try {
        let found = await invoke<SshAgentKeys>("ssh_agent_keys", { wait: false });
        if (active && found.incomplete) {
          setAgentKeys(found.keys);
          setAgentsLeft("waiting");
          found = await invoke<SshAgentKeys>("ssh_agent_keys", { wait: true });
        }
        if (active) {
          setAgentKeys(found.keys);
          setAgentsLeft(found.incomplete ? "silent" : "");
        }
      } catch (cause) {
        if (active) {
          setAgentKeys((keys) => keys ?? []);
          setAgentsLeft("");
          setAgentError(String(cause));
        }
      }
    }
    setAgentKeys(null);
    setAgentError("");
    setAgentsLeft("");
    void load();
    return () => {
      active = false;
    };
  }, [usesAgent, agentRequest]);
  const agentKeyName = (publicKey?: string) => {
    const key = agentKeys?.find((entry) => entry.publicKey === publicKey);
    return key && sshAgentKeyLabel(key, agentKeys ?? []);
  };
  const keyLabel = (account: GitAccount) =>
    account.sshAgent
      ? account.sshAgentKey && account.sshAgentKeyName
        ? t("accounts.sshAgentNamedKey", { name: account.sshAgentKeyName })
        : t("accounts.sshAgentInUse")
      : account.sshKeyPath || t("accounts.noKeySelected");
  async function chooseKey() {
    try {
      const path = await invoke<string | null>("select_ssh_key", { language });
      if (path) setDraft((value) => (value ? { ...value, sshKeyPath: path } : null));
    } catch (cause) {
      setError(String(cause));
    }
  }
  return (
    <section className="git-account-settings" aria-labelledby="git-account-settings-title">
      <div className="git-account-settings-heading">
        <h3 id="git-account-settings-title">{t("accounts.title")}</h3>
        <button
          type="button"
          onClick={() => {
            setDraft({ id: crypto.randomUUID(), name: "", email: "", sshKeyPath: "" });
            setError("");
          }}
        >
          <Icon name="plus" size={14} />
          {t("accounts.add")}
        </button>
      </div>
      {current?.name && (
        <div className="git-account-current">
          <AccountAvatar name={current.name} email={current.email ?? ""} size={40} />
          <span className="git-account-current-identity">
            <small>{t("accounts.inUseInRepository")}</small>
            <strong>{current.name}</strong>
            <span>{current.email}</span>
          </span>
        </div>
      )}
      <p>{t("accounts.changeActiveHint")}</p>
      <div className="git-account-list">
        {accounts.map((account) => (
          <article className="git-account-card" key={account.id}>
            <AccountAvatar name={account.name} email={account.email} size={40} />
            <div className="git-account-card-identity">
              <strong>{account.name}</strong>
              <span>{account.email}</span>
              <code title={keyLabel(account)}>{keyLabel(account)}</code>
            </div>
            <div className="git-account-card-actions">
              {isActiveGitAccount(account, current) ? (
                <span className="account-in-use">
                  <Icon name="check" size={12} />
                  {t("accounts.inUse")}
                </span>
              ) : (
                current?.id === account.id && (
                  <span className="account-to-apply">{t("accounts.notApplied")}</span>
                )
              )}
              <button
                type="button"
                aria-label={t("accounts.editNamed", { name: account.name })}
                title={t("accounts.editNamed", { name: account.name })}
                onClick={() => {
                  setDraft({ ...account });
                  setError("");
                }}
              >
                {t("common.edit")}
              </button>
              <button
                type="button"
                aria-label={t("accounts.removeNamed", { name: account.name })}
                title={t("accounts.removeNamed", { name: account.name })}
                onClick={() => {
                  onChange(accounts.filter((entry) => entry.id !== account.id));
                  if (draft?.id === account.id) setDraft(null);
                }}
              >
                {t("common.remove")}
              </button>
            </div>
          </article>
        ))}
      </div>
      {!accounts.length && <p>{t("accounts.emptyHint")}</p>}
      {draft && (
        <form
          className="git-account-editor"
          onSubmit={(event) => {
            event.preventDefault();
            if (!draft.name.trim() || !draft.email.trim()) return;
            const saved = {
              ...draft,
              name: draft.name.trim(),
              email: draft.email.trim(),
              ...(draft.sshAgent
                ? {
                    sshKeyPath: "",
                    sshAgentKeyName: agentKeyName(draft.sshAgentKey) ?? draft.sshAgentKeyName,
                  }
                : { sshAgentKey: undefined, sshAgentKeyName: undefined }),
            };
            onChange(
              accounts.some((account) => account.id === saved.id)
                ? accounts.map((account) => (account.id === saved.id ? saved : account))
                : [...accounts, saved],
            );
            setDraft(null);
            setError("");
          }}
        >
          <h4>
            {t(
              accounts.some((account) => account.id === draft.id)
                ? "accounts.edit"
                : "accounts.new",
            )}
          </h4>
          <label>
            {t("accounts.authorName")}
            <input
              autoFocus
              value={draft.name}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              required
            />
          </label>
          <label>
            {t("accounts.authorEmail")}
            <input
              type="email"
              value={draft.email}
              onChange={(event) => setDraft({ ...draft, email: event.target.value })}
              required
            />
          </label>
          <label className="git-account-ssh-https">
            <input
              type="checkbox"
              checked={usesAgent}
              onChange={(event) => setDraft({ ...draft, sshAgent: event.target.checked })}
            />
            <span>
              <strong>{t("accounts.sshAgent")}</strong>
              <small>{t("accounts.sshAgentHint")}</small>
            </span>
          </label>
          {usesAgent ? (
            <div className="git-account-agent-key">
              <div className="git-account-agent-row">
                <label>
                  {t("accounts.sshAgentKey")}
                  <select
                    className="settings-select"
                    disabled={!agentKeys}
                    value={draft.sshAgentKey ?? ""}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        sshAgentKey: event.target.value,
                        sshAgentKeyName: agentKeyName(event.target.value),
                      })
                    }
                  >
                    <option value="">{t("accounts.sshAgentAnyKey")}</option>
                    {agentKeys?.map((key) => (
                      <option key={key.publicKey} value={key.publicKey}>
                        {sshAgentKeyLabel(key, agentKeys)}
                      </option>
                    ))}
                    {draft.sshAgentKey &&
                      !agentKeys?.some((key) => key.publicKey === draft.sshAgentKey) && (
                        <option value={draft.sshAgentKey}>
                          {!agentKeys || agentsLeft === "waiting"
                            ? (draft.sshAgentKeyName ?? t("common.pleaseWait"))
                            : draft.sshAgentKeyName
                              ? t("accounts.sshAgentSavedNamedKey", { name: draft.sshAgentKeyName })
                              : t("accounts.sshAgentSavedKey")}
                        </option>
                      )}
                  </select>
                </label>
                <button
                  type="button"
                  disabled={!agentKeys || agentsLeft === "waiting"}
                  aria-label={t("accounts.sshAgentRefresh")}
                  title={t("accounts.sshAgentRefresh")}
                  onClick={() => setAgentRequest((value) => value + 1)}
                >
                  <Icon name="refresh-cw" size={14} />
                </button>
              </div>
              {!agentKeys ? (
                <p role="status">{t("common.pleaseWait")}</p>
              ) : agentError ? (
                <p className="git-account-error" role="alert">
                  {message(agentError)}
                </p>
              ) : agentsLeft ? (
                <p role="status">
                  {t(
                    agentsLeft === "waiting"
                      ? "accounts.sshAgentWaiting"
                      : "accounts.sshAgentSilent",
                  )}
                </p>
              ) : (
                !agentKeys.length && <p role="status">{t("accounts.sshAgentEmpty")}</p>
              )}
              {!draft.sshAgentKey && <p>{t("accounts.sshAgentAnyKeyHint")}</p>}
            </div>
          ) : (
            <div className="git-account-key">
              <span>{t("accounts.sshPrivateKey")}</span>
              <code title={draft.sshKeyPath || t("accounts.noKeySelected")}>
                {draft.sshKeyPath || t("accounts.noKeySelected")}
              </code>
              <button type="button" onClick={() => void chooseKey()}>
                {t("accounts.chooseKey")}
              </button>
              {draft.sshKeyPath && (
                <button type="button" onClick={() => setDraft({ ...draft, sshKeyPath: "" })}>
                  {t("accounts.removeKey")}
                </button>
              )}
            </div>
          )}
          {(usesAgent || draft.sshKeyPath) && (
            <label className="git-account-ssh-https">
              <input
                type="checkbox"
                checked={!!draft.sshForHttps}
                onChange={(event) => setDraft({ ...draft, sshForHttps: event.target.checked })}
              />
              <span>
                <strong>{t("accounts.sshForHttps")}</strong>
                <small>{t("accounts.sshForHttpsHint")}</small>
              </span>
            </label>
          )}
          {!((usesAgent || draft.sshKeyPath) && draft.sshForHttps) && (
            <p>{t("accounts.sshKeyHint")}</p>
          )}
          <div className="git-account-editor-actions">
            <button
              type="submit"
              className="primary"
              disabled={!draft.name.trim() || !draft.email.trim()}
            >
              {t("accounts.save")}
            </button>
            <button type="button" onClick={() => setDraft(null)}>
              {t("common.cancel")}
            </button>
          </div>
        </form>
      )}
      {current?.id &&
        accounts.some(
          (account) => account.id === current.id && !isActiveGitAccount(account, current),
        ) && <p>{t("accounts.reselectToApplyHint")}</p>}
      {error && (
        <p className="git-account-error" role="alert">
          {message(error)}
        </p>
      )}
    </section>
  );
}
