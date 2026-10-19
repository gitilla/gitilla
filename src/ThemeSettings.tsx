import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { GitAccount, RepositoryGitAccount } from "./gitAccounts";
import GitAccountSettings from "./GitAccountSettings";
import { LanguageSelector, useI18n } from "./i18n";
import { themes, type ThemePreference } from "./themes";
import type { EditorPreferences } from "./editorPreferences";
import { defaultPanelPreferences, type PanelPreferences } from "./panelPreferences";
import { Icon } from "./WorkspaceControls";
import { modifierKey } from "./CommandPalette";
import { defaultZoom, stepZoom, zoomLevels } from "./zoom";
import "./ThemeSettings.css";

export type SettingsSection = "general" | "appearance" | "editor" | "accounts";
const settingsSections = [
  { id: "general", label: "Generali", icon: "settings-2" },
  { id: "appearance", label: "Aspetto", icon: "layers" },
  { id: "editor", label: "Editor e diff", icon: "square-pen" },
  { id: "accounts", label: "Account Git", icon: "user-round" },
] as const;

export function ThemeChoices({ selected, onChange }: { selected: ThemePreference; onChange: (id: ThemePreference) => void }) {
  const { t } = useI18n();
  const light = themes.find((theme) => theme.id === "github-light")!, dark = themes[0];
  return <fieldset className="theme-choices"><legend>{t("Tema dell’app")}</legend><p>{t("Il tema si applica subito e viene ricordato su questo dispositivo.")}</p><div className="theme-grid">
    <label className={`theme-choice${selected === "system" ? " theme-selected" : ""}`}>
      <input type="radio" name="app-theme" value="system" checked={selected === "system"} onChange={() => onChange("system")} />
      <span className="theme-preview" aria-hidden="true" style={{ background: `linear-gradient(135deg, ${light.bg} 50%, ${dark.bg} 50%)`, color: dark.text, "--preview-panel": dark.panel } as CSSProperties}><span className="theme-preview-sidebar" /><span className="theme-preview-code"><i style={{ background: dark.purple }} /><i style={{ background: dark.green }} /><i style={{ background: light.blue }} /><i style={{ background: light.red }} /></span></span>
      <span className="theme-choice-name">{t("Automatico")}<small>{t("Segue il sistema")}</small></span>
    </label>
    {themes.map((theme) => <label className={`theme-choice${selected === theme.id ? " theme-selected" : ""}`} key={theme.id}>
      <input type="radio" name="app-theme" value={theme.id} checked={selected === theme.id} onChange={() => onChange(theme.id)} />
      <span className="theme-preview" aria-hidden="true" style={{ background: theme.bg, color: theme.text, "--preview-panel": theme.panel } as CSSProperties}><span className="theme-preview-sidebar" /><span className="theme-preview-code"><i style={{ background: theme.purple }} /><i style={{ background: theme.green }} /><i style={{ background: theme.blue }} /><i style={{ background: theme.red }} /></span></span>
      <span className="theme-choice-name">{theme.name}<small>{theme.mode === "light" ? t("Chiaro") : t("Scuro")}</small></span>
    </label>)}
  </div></fieldset>;
}

export default function ThemeSettings({ open, onClose, selected, onChange, editorPreferences, onEditorPreferencesChange, panelPreferences = defaultPanelPreferences, onPanelPreferencesChange = () => {}, gitAccounts = [], onGitAccountsChange = () => {}, currentGitAccount = null, initialSection = "general", zoom = defaultZoom, onZoomChange = () => {} }: { open: boolean; onClose: () => void; selected: ThemePreference; onChange: (id: ThemePreference) => void; editorPreferences: EditorPreferences; onEditorPreferencesChange: (value: EditorPreferences) => void; panelPreferences?: PanelPreferences; onPanelPreferencesChange?: (value: PanelPreferences) => void; gitAccounts?: GitAccount[]; onGitAccountsChange?: (accounts: GitAccount[]) => void; currentGitAccount?: RepositoryGitAccount | null; initialSection?: SettingsSection; zoom?: number; onZoomChange?: (value: number) => void }) {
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
    <header><h2 id="theme-settings-title"><Icon name="settings-2" />{t("Settings")}</h2><button className="icon-button" onClick={onClose} aria-label={t("Chiudi impostazioni")} title={t("Chiudi impostazioni")}><Icon name="x" /></button></header>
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
        {section === "appearance" && <><div className="settings-page-heading"><h3>{t("Aspetto")}</h3><p>{t("Scegli i colori dell’interfaccia.")}</p></div><ThemeChoices selected={selected} onChange={onChange} /><div className="editor-settings layout-settings"><label><span><strong>{t("Pannello commit come voce del menu")}</strong><small>{t("Sposta il pannello commit e staging accanto al menu laterale e lo apre e ripiega dalla sua voce nel menu.")}</small></span><input type="checkbox" checked={panelPreferences.commitPanelInMenu} onChange={(event) => onPanelPreferencesChange({ ...panelPreferences, commitPanelInMenu: event.target.checked })} /></label><label><span><strong>{t("Grafo compatto")}</strong><small>{t("Righe più basse nel grafo dei commit, per vederne di più.")}</small></span><input type="checkbox" checked={panelPreferences.compactGraph} onChange={(event) => onPanelPreferencesChange({ ...panelPreferences, compactGraph: event.target.checked })} /></label><label><span><strong>{t("Tab e azioni su una riga")}</strong><small>{t("Tab dei repository, ricerca, Pull e Push nella stessa barra. Disattiva per tenere le azioni su una riga separata sotto le tab.")}</small></span><input type="checkbox" checked={panelPreferences.singleRowHeader} onChange={(event) => onPanelPreferencesChange({ ...panelPreferences, singleRowHeader: event.target.checked })} /></label><div className="zoom-setting"><span><strong id="zoom-setting-title">{t("Zoom")}</strong><small>{t("Ingrandisce o riduce tutta l’interfaccia. Anche con {modifier} + e {modifier} -, {modifier} 0 torna al 100%.", { modifier: modifierKey })}</small></span><div className="zoom-control" role="group" aria-labelledby="zoom-setting-title"><button type="button" className="icon-button" disabled={zoom <= zoomLevels[0]} onClick={() => onZoomChange(stepZoom(zoom, -1))} aria-label={t("Riduci zoom")} title={t("Riduci zoom")}><Icon name="minus" size={14} /></button><output aria-live="polite">{Math.round(zoom * 100)}%</output><button type="button" className="icon-button" disabled={zoom >= zoomLevels[zoomLevels.length - 1]} onClick={() => onZoomChange(stepZoom(zoom, 1))} aria-label={t("Aumenta zoom")} title={t("Aumenta zoom")}><Icon name="plus" size={14} /></button><button type="button" className="zoom-reset" disabled={zoom === defaultZoom} onClick={() => onZoomChange(defaultZoom)}>{t("Ripristina")}</button></div></div></div></>}
        {section === "editor" && <><div className="settings-page-heading"><h3>{t("Editor e diff")}</h3><p>{t("Personalizza la lettura del codice e delle modifiche.")}</p></div><div className="editor-settings"><label><span><strong>{t("Syntax highlighting")}</strong><small>{t("Distingue gli elementi del codice con colori diversi.")}</small></span><input type="checkbox" checked={editorPreferences.syntaxHighlighting} onChange={(event) => onEditorPreferencesChange({ ...editorPreferences, syntaxHighlighting: event.target.checked })} /></label><label><span><strong>{t("Numeri di riga")}</strong><small>{t("Mostra i riferimenti alle righe nel codice e nei diff.")}</small></span><input type="checkbox" checked={editorPreferences.lineNumbers} onChange={(event) => onEditorPreferencesChange({ ...editorPreferences, lineNumbers: event.target.checked })} /></label></div></>}
        {section === "accounts" && <GitAccountSettings accounts={gitAccounts} onChange={onGitAccountsChange} current={currentGitAccount} />}
      </section>
    </div>
  </dialog>;
}
