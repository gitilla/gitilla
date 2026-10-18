import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { GitAccount, RepositoryGitAccount } from "./gitAccounts";
import GitAccountSettings from "./GitAccountSettings";
import { LanguageSelector, useI18n } from "./i18n";
import { themes, type ThemeId } from "./themes";
import type { EditorPreferences } from "./editorPreferences";
import { Icon } from "./WorkspaceControls";
import "./ThemeSettings.css";

export type SettingsSection = "general" | "appearance" | "editor" | "accounts";
const settingsSections = [
  { id: "general", label: "Generali", icon: "settings-2" },
  { id: "appearance", label: "Aspetto", icon: "layers" },
  { id: "editor", label: "Editor e diff", icon: "square-pen" },
  { id: "accounts", label: "Account Git", icon: "user-round" },
] as const;

export function ThemeChoices({ selected, onChange }: { selected: ThemeId; onChange: (id: ThemeId) => void }) {
  const { t } = useI18n();
  return <fieldset className="theme-choices"><legend>{t("Tema dell’app")}</legend><p>{t("Il tema si applica subito e viene ricordato su questo dispositivo.")}</p><div className="theme-grid">
    {themes.map((theme) => <label className={`theme-choice${selected === theme.id ? " theme-selected" : ""}`} key={theme.id}>
      <input type="radio" name="app-theme" value={theme.id} checked={selected === theme.id} onChange={() => onChange(theme.id)} />
      <span className="theme-preview" aria-hidden="true" style={{ background: theme.bg, color: theme.text, "--preview-panel": theme.panel } as CSSProperties}><span className="theme-preview-sidebar" /><span className="theme-preview-code"><i style={{ background: theme.purple }} /><i style={{ background: theme.green }} /><i style={{ background: theme.blue }} /><i style={{ background: theme.red }} /></span></span>
      <span className="theme-choice-name">{theme.name}<small>{theme.mode === "light" ? t("Chiaro") : t("Scuro")}</small></span>
    </label>)}
  </div></fieldset>;
}

export default function ThemeSettings({ open, onClose, selected, onChange, editorPreferences, onEditorPreferencesChange, gitAccounts = [], onGitAccountsChange = () => {}, currentGitAccount = null, initialSection = "general" }: { open: boolean; onClose: () => void; selected: ThemeId; onChange: (id: ThemeId) => void; editorPreferences: EditorPreferences; onEditorPreferencesChange: (value: EditorPreferences) => void; gitAccounts?: GitAccount[]; onGitAccountsChange?: (accounts: GitAccount[]) => void; currentGitAccount?: RepositoryGitAccount | null; initialSection?: SettingsSection }) {
  const { t } = useI18n();
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const dialog = useRef<HTMLDialogElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (open) {
      setSection(initialSection);
      previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.current?.showModal();
    } else if (dialog.current?.open) {
      dialog.current.close(); previousFocus.current?.focus();
    }
  }, [open, initialSection]);
  return <dialog ref={dialog} className="theme-settings" aria-labelledby="theme-settings-title" onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <header><h2 id="theme-settings-title"><Icon name="settings-2" />{t("Settings")}</h2><button className="icon-button" onClick={onClose} aria-label={t("Chiudi impostazioni")}><Icon name="x" /></button></header>
    <div className="settings-body">
      <nav className="settings-navigation" role="tablist" aria-label={t("Sezioni impostazioni")} aria-orientation="vertical" onKeyDown={(event) => {
        if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        const index = settingsSections.findIndex((item) => item.id === section);
        const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : Math.max(0, Math.min(tabs.length - 1, index + (["ArrowUp", "ArrowLeft"].includes(event.key) ? -1 : 1)));
        setSection(settingsSections[next].id); tabs[next]?.focus();
      }}>{settingsSections.map((item) => <button type="button" key={item.id} id={`settings-tab-${item.id}`} role="tab" aria-selected={section === item.id} aria-controls="settings-section-panel" tabIndex={section === item.id ? 0 : -1} onClick={() => setSection(item.id)}><Icon name={item.icon} size={16} />{t(item.label)}</button>)}</nav>
      <section className="settings-content" id="settings-section-panel" role="tabpanel" aria-labelledby={`settings-tab-${section}`} tabIndex={0}>
        {section === "general" && <><div className="settings-page-heading"><h3>{t("Generali")}</h3><p>{t("Preferenze dell’app su questo dispositivo.")}</p></div><fieldset className="language-settings"><legend>{t("Lingua dell’app")}</legend><LanguageSelector /></fieldset></>}
        {section === "appearance" && <><div className="settings-page-heading"><h3>{t("Aspetto")}</h3><p>{t("Scegli i colori dell’interfaccia.")}</p></div><ThemeChoices selected={selected} onChange={onChange} /></>}
        {section === "editor" && <><div className="settings-page-heading"><h3>{t("Editor e diff")}</h3><p>{t("Personalizza la lettura del codice e delle modifiche.")}</p></div><div className="editor-settings"><label><span><strong>{t("Syntax highlighting")}</strong><small>{t("Distingue gli elementi del codice con colori diversi.")}</small></span><input type="checkbox" checked={editorPreferences.syntaxHighlighting} onChange={(event) => onEditorPreferencesChange({ ...editorPreferences, syntaxHighlighting: event.target.checked })} /></label><label><span><strong>{t("Numeri di riga")}</strong><small>{t("Mostra i riferimenti alle righe nel codice e nei diff.")}</small></span><input type="checkbox" checked={editorPreferences.lineNumbers} onChange={(event) => onEditorPreferencesChange({ ...editorPreferences, lineNumbers: event.target.checked })} /></label></div></>}
        {section === "accounts" && <GitAccountSettings accounts={gitAccounts} onChange={onGitAccountsChange} current={currentGitAccount} />}
      </section>
    </div>
  </dialog>;
}
