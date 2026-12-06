import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isActiveGitAccount, type GitAccount, type RepositoryGitAccount } from "./gitAccounts";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import "./GitAccountSettings.css";
import AccountAvatar from "./AccountAvatar";

export default function GitAccountSettings({ accounts, current, onChange }: { accounts: GitAccount[]; current: RepositoryGitAccount | null; onChange: (accounts: GitAccount[]) => void }) {
  const { t, language, message } = useI18n();
  const [draft, setDraft] = useState<GitAccount | null>(null);
  const [error, setError] = useState("");
  async function chooseKey() {
    try {
      const path = await invoke<string | null>("select_ssh_key", { language });
      if (path) setDraft((value) => value ? { ...value, sshKeyPath: path } : null);
    } catch (cause) { setError(String(cause)); }
  }
  return <section className="git-account-settings" aria-labelledby="git-account-settings-title">
    <div className="git-account-settings-heading"><h3 id="git-account-settings-title">{t("accounts.title")}</h3><button type="button" onClick={() => { setDraft({ id: crypto.randomUUID(), name: "", email: "", sshKeyPath: "" }); setError(""); }}><Icon name="plus" size={14} />{t("accounts.add")}</button></div>
    {current?.name && <div className="git-account-current"><AccountAvatar name={current.name} email={current.email ?? ""} size={40} /><span className="git-account-current-identity"><small>{t("accounts.inUseInRepository")}</small><strong>{current.name}</strong><span>{current.email}</span></span></div>}
    <p>{t("accounts.changeActiveHint")}</p>
    <div className="git-account-list">{accounts.map((account) => <article className="git-account-card" key={account.id}>
      <AccountAvatar name={account.name} email={account.email} size={40} />
      <div className="git-account-card-identity"><strong>{account.name}</strong><span>{account.email}</span><code title={account.sshKeyPath || t("accounts.noKeySelected")}>{account.sshKeyPath || t("accounts.noKeySelected")}</code></div>
      <div className="git-account-card-actions">{isActiveGitAccount(account, current) ? <span className="account-in-use"><Icon name="check" size={12} />{t("accounts.inUse")}</span> : current?.id === account.id && <span className="account-to-apply">{t("accounts.notApplied")}</span>}<button type="button" aria-label={t("accounts.editNamed", { name: account.name })} title={t("accounts.editNamed", { name: account.name })} onClick={() => { setDraft({ ...account }); setError(""); }}>{t("common.edit")}</button><button type="button" aria-label={t("accounts.removeNamed", { name: account.name })} title={t("accounts.removeNamed", { name: account.name })} onClick={() => { onChange(accounts.filter((entry) => entry.id !== account.id)); if (draft?.id === account.id) setDraft(null); }}>{t("common.remove")}</button></div>
    </article>)}</div>
    {!accounts.length && <p>{t("accounts.emptyHint")}</p>}
    {draft && <form className="git-account-editor" onSubmit={(event) => {
      event.preventDefault();
      if (!draft.name.trim() || !draft.email.trim()) return;
      const saved = { ...draft, name: draft.name.trim(), email: draft.email.trim() };
      onChange(accounts.some((account) => account.id === saved.id) ? accounts.map((account) => account.id === saved.id ? saved : account) : [...accounts, saved]);
      setDraft(null); setError("");
    }}>
      <h4>{t(accounts.some((account) => account.id === draft.id) ? "accounts.edit" : "accounts.new")}</h4>
      <label>{t("accounts.authorName")}<input autoFocus value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} required /></label>
      <label>{t("accounts.authorEmail")}<input type="email" value={draft.email} onChange={(event) => setDraft({ ...draft, email: event.target.value })} required /></label>
      <div className="git-account-key"><span>{t("accounts.sshPrivateKey")}</span><code title={draft.sshKeyPath || t("accounts.noKeySelected")}>{draft.sshKeyPath || t("accounts.noKeySelected")}</code><button type="button" onClick={() => void chooseKey()}>{t("accounts.chooseKey")}</button>{draft.sshKeyPath && <button type="button" onClick={() => setDraft({ ...draft, sshKeyPath: "" })}>{t("accounts.removeKey")}</button>}</div>
      {draft.sshKeyPath && <label className="git-account-ssh-https"><input type="checkbox" checked={!!draft.sshForHttps} onChange={(event) => setDraft({ ...draft, sshForHttps: event.target.checked })} /><span><strong>{t("accounts.sshForHttps")}</strong><small>{t("accounts.sshForHttpsHint")}</small></span></label>}
      {!(draft.sshKeyPath && draft.sshForHttps) && <p>{t("accounts.sshKeyHint")}</p>}
      <div className="git-account-editor-actions"><button type="submit" className="primary" disabled={!draft.name.trim() || !draft.email.trim()}>{t("accounts.save")}</button><button type="button" onClick={() => setDraft(null)}>{t("common.cancel")}</button></div>
    </form>}
    {current?.id && accounts.some((account) => account.id === current.id && !isActiveGitAccount(account, current)) && <p>{t("accounts.reselectToApplyHint")}</p>}
    {error && <p className="git-account-error" role="alert">{message(error)}</p>}
  </section>;
}
