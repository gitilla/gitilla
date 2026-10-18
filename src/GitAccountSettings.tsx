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
    <div className="git-account-settings-heading"><h3 id="git-account-settings-title">{t("Account Git")}</h3><button type="button" onClick={() => { setDraft({ id: crypto.randomUUID(), name: "", email: "", sshKeyPath: "" }); setError(""); }}><Icon name="plus" size={14} />{t("Aggiungi account")}</button></div>
    {current?.name && <div className="git-account-current"><AccountAvatar name={current.name} email={current.email ?? ""} size={40} /><span className="git-account-current-identity"><small>{t("In uso in questo repository")}</small><strong>{current.name}</strong><span>{current.email}</span></span></div>}
    <p>{t("L’account in uso si cambia dalla barra principale del repository.")}</p>
    <div className="git-account-list">{accounts.map((account) => <article className="git-account-card" key={account.id}>
      <AccountAvatar name={account.name} email={account.email} size={40} />
      <div className="git-account-card-identity"><strong>{account.name}</strong><span>{account.email}</span><code title={account.sshKeyPath || t("Nessuna chiave selezionata")}>{account.sshKeyPath || t("Nessuna chiave selezionata")}</code></div>
      <div className="git-account-card-actions">{isActiveGitAccount(account, current) ? <span className="account-in-use"><Icon name="check" size={12} />{t("In uso")}</span> : current?.id === account.id && <span className="account-to-apply">{t("Da applicare")}</span>}<button type="button" aria-label={t("Modifica account {name}", { name: account.name })} title={t("Modifica account {name}", { name: account.name })} onClick={() => { setDraft({ ...account }); setError(""); }}>{t("Modifica")}</button><button type="button" aria-label={t("Rimuovi account {name}", { name: account.name })} title={t("Rimuovi account {name}", { name: account.name })} onClick={() => { onChange(accounts.filter((entry) => entry.id !== account.id)); if (draft?.id === account.id) setDraft(null); }}>{t("Rimuovi")}</button></div>
    </article>)}</div>
    {!accounts.length && <p>{t("Aggiungi un account con nome, email e una chiave SSH opzionale.")}</p>}
    {draft && <form className="git-account-editor" onSubmit={(event) => {
      event.preventDefault();
      if (!draft.name.trim() || !draft.email.trim()) return;
      const saved = { ...draft, name: draft.name.trim(), email: draft.email.trim() };
      onChange(accounts.some((account) => account.id === saved.id) ? accounts.map((account) => account.id === saved.id ? saved : account) : [...accounts, saved]);
      setDraft(null); setError("");
    }}>
      <h4>{t(accounts.some((account) => account.id === draft.id) ? "Modifica account" : "Nuovo account")}</h4>
      <label>{t("Nome autore")}<input autoFocus value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} required /></label>
      <label>{t("Email autore")}<input type="email" value={draft.email} onChange={(event) => setDraft({ ...draft, email: event.target.value })} required /></label>
      <div className="git-account-key"><span>{t("Chiave SSH privata")}</span><code title={draft.sshKeyPath || t("Nessuna chiave selezionata")}>{draft.sshKeyPath || t("Nessuna chiave selezionata")}</code><button type="button" onClick={() => void chooseKey()}>{t("Scegli chiave")}</button>{draft.sshKeyPath && <button type="button" onClick={() => setDraft({ ...draft, sshKeyPath: "" })}>{t("Rimuovi chiave")}</button>}</div>
      <p>{t("La chiave viene usata con remote SSH; HTTPS continua a usare le credenziali salvate.")}</p>
      <div className="git-account-editor-actions"><button type="submit" className="primary" disabled={!draft.name.trim() || !draft.email.trim()}>{t("Salva account")}</button><button type="button" onClick={() => setDraft(null)}>{t("Annulla")}</button></div>
    </form>}
    {current?.id && accounts.some((account) => account.id === current.id && !isActiveGitAccount(account, current)) && <p>{t("Seleziona di nuovo l’account nella barra principale per applicare le modifiche.")}</p>}
    {error && <p className="git-account-error" role="alert">{message(error)}</p>}
  </section>;
}
