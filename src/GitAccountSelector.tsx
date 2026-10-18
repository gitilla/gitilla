import { useEffect, useRef } from "react";
import { useI18n } from "./i18n";
import { isActiveGitAccount, type GitAccount, type RepositoryGitAccount } from "./gitAccounts";
import { Icon } from "./WorkspaceControls";
import "./GitAccountSelector.css";
import AccountAvatar from "./AccountAvatar";

export default function GitAccountSelector({ accounts, current, disabled, onSelect, onSettings }: { accounts: GitAccount[]; current: RepositoryGitAccount | null; disabled: boolean; onSelect: (id: string) => void; onSettings?: () => void }) {
  const { t } = useI18n();
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const dismiss = (event: PointerEvent) => { if (details.current && !details.current.contains(event.target as Node)) details.current.open = false; };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, []);
  useEffect(() => { if (disabled && details.current) details.current.open = false; }, [disabled]);
  const close = () => { if (details.current) details.current.open = false; };
  const choose = (id: string) => { close(); details.current?.querySelector("summary")?.focus(); onSelect(id); };
  return <details ref={details} className="git-account-selector" onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); details.current?.querySelector("summary")?.focus(); } }}>
    <summary title={current ? `${current.name} · ${current.email}` : t("Seleziona account")} aria-label={t("Account in uso: {name}, {email}", { name: current?.name || t("Nessun account selezionato"), email: current?.email || "" })} aria-disabled={disabled} onClick={(event) => { if (disabled) event.preventDefault(); }}>
      <AccountAvatar name={current?.name ?? ""} email={current?.email ?? ""} size={24} /><span className="account-selector-identity"><strong>{current?.name || t("Seleziona account")}</strong><small>{current?.email || t("Account del repository")}</small></span><Icon name="chevron-down" size={12} />
    </summary>
    <div className="git-account-menu">
      <p>{t("Account del repository")}</p>
      {accounts.map((account) => <button type="button" key={account.id} aria-pressed={isActiveGitAccount(account, current)} disabled={disabled} onClick={() => choose(account.id)}><AccountAvatar name={account.name} email={account.email} /><span className="account-menu-identity"><strong>{account.name}</strong><small>{account.email}</small></span>{isActiveGitAccount(account, current) && <Icon name="check" size={16} />}</button>)}
      {!accounts.length && <p>{t("Aggiungi un account dalle impostazioni.")}</p>}
      {current?.id && <button type="button" className="account-menu-action" disabled={disabled} onClick={() => choose("")}>{t("Ripristina configurazione precedente")}</button>}
      <button type="button" className="account-menu-action" onClick={() => { close(); details.current?.querySelector("summary")?.focus(); onSettings?.(); }}><Icon name="settings-2" size={14} />{t("Gestisci account")}</button>
    </div>
  </details>;
}
