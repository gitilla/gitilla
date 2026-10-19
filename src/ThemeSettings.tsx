import { Fragment, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { GitAccount, RepositoryGitAccount } from "./gitAccounts";
import GitAccountSettings from "./GitAccountSettings";
import GitLabSettings from "./GitLabSettings";
import { useI18n, type Language } from "./i18n";
import { themes, type ThemePreference } from "./themes";
import { defaultEditorPreferences, type EditorPreferences } from "./editorPreferences";
import { defaultPanelPreferences, type PanelPreferences } from "./panelPreferences";
import { defaultGraphPreferences, setGraphPreferences, useGraphPreferences, type GraphPreferences } from "./graphPreferences";
import { Icon } from "./WorkspaceControls";
import { modifierKey } from "./CommandPalette";
import { defaultZoom, stepZoom, zoomLevels } from "./zoom";
import { matchesSearch, searchRanges } from "./settingsSearch";
import "./RepositoryDialogs.css";
import "./ThemeSettings.css";

export type SettingsSection = "general" | "layout" | "graph" | "editor" | "accounts" | "gitlab";
// Sections go from the whole app, to the repository window from top to bottom, to Git.
const settingsSections: { id: SettingsSection; group: string; label: string; description: string; icon: string }[] = [
  { id: "general", group: "Tutta l’app", label: "Interfaccia", description: "Lingua, colori e dimensione di tutta l’app.", icon: "palette" },
  { id: "layout", group: "Repository", label: "Layout", description: "Barre e pannelli della finestra del repository.", icon: "panels-top-left" },
  { id: "graph", group: "Repository", label: "Grafo", description: "Aiuti alla lettura del grafo dei commit. Si cambiano anche col tasto destro sull’intestazione del grafo.", icon: "git-fork" },
  { id: "editor", group: "Repository", label: "Editor e diff", description: "Lettura del codice e delle modifiche.", icon: "square-pen" },
  { id: "gitlab", group: "Git", label: "GitLab", description: "Connessioni GitLab per le pipeline del progetto.", icon: "workflow" },
  { id: "accounts", group: "Git", label: "Account Git", description: "Identità e chiavi SSH usate per i commit.", icon: "user-round" },
];

// One row of the settings list. Every visible preference is declared here once, so the
// section pages and the search results always show the same rows in the same order.
type SettingRow = { id: string; section: SettingsSection; title: string; description: string; keywords: string; control: ReactNode; modified?: boolean; onReset?: () => void; wide?: boolean };

export function ThemeChoices({ selected, onChange }: { selected: ThemePreference; onChange: (id: ThemePreference) => void }) {
  const { t } = useI18n();
  const light = themes.find((theme) => theme.id === "github-light")!, dark = themes[0];
  return <fieldset className="theme-choices"><legend className="sr-only">{t("Tema")}</legend><div className="theme-grid">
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

function Highlighted({ text, query }: { text: string; query: string }) {
  const ranges = searchRanges(text, query);
  if (!ranges.length) return <>{text}</>;
  const parts: ReactNode[] = [];
  let last = 0;
  for (const [start, end] of ranges) { parts.push(text.slice(last, start), <mark key={start}>{text.slice(start, end)}</mark>); last = end; }
  parts.push(text.slice(last));
  return <>{parts}</>;
}

export default function ThemeSettings({ open, onClose, selected, onChange, editorPreferences, onEditorPreferencesChange, panelPreferences = defaultPanelPreferences, onPanelPreferencesChange = () => {}, gitAccounts = [], onGitAccountsChange = () => {}, currentGitAccount = null, initialSection = "general", zoom = defaultZoom, onZoomChange = () => {} }: { open: boolean; onClose: () => void; selected: ThemePreference; onChange: (id: ThemePreference) => void; editorPreferences: EditorPreferences; onEditorPreferencesChange: (value: EditorPreferences) => void; panelPreferences?: PanelPreferences; onPanelPreferencesChange?: (value: PanelPreferences) => void; gitAccounts?: GitAccount[]; onGitAccountsChange?: (accounts: GitAccount[]) => void; currentGitAccount?: RepositoryGitAccount | null; initialSection?: SettingsSection; zoom?: number; onZoomChange?: (value: number) => void }) {
  const { t, language, setLanguage } = useI18n();
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const [query, setQuery] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (open) {
      setSection(initialSection); setQuery("");
      previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.current?.showModal();
      search.current?.focus();
    } else if (dialog.current?.open) {
      dialog.current.close(); previousFocus.current?.focus();
    }
  }, [open, initialSection]);

  const checkbox = (checked: boolean, onToggle: (value: boolean) => void, label: string) => <input type="checkbox" aria-label={t(label)} checked={checked} onChange={(event) => onToggle(event.target.checked)} />;
  const panel = <K extends keyof PanelPreferences>(key: K, value: PanelPreferences[K]) => onPanelPreferencesChange({ ...panelPreferences, [key]: value });
  const editor = <K extends keyof EditorPreferences>(key: K, value: EditorPreferences[K]) => onEditorPreferencesChange({ ...editorPreferences, [key]: value });
  const graph = useGraphPreferences();
  const graphRow = (key: keyof GraphPreferences, title: string, description: string, keywords: string): SettingRow => ({ id: `graph-${key}`, section: "graph", title, description, keywords, modified: graph[key] !== defaultGraphPreferences[key], onReset: () => setGraphPreferences({ [key]: defaultGraphPreferences[key] }), control: checkbox(graph[key], (value) => setGraphPreferences({ [key]: value }), title) });
  const rows: SettingRow[] = [
    { id: "gitlab", section: "gitlab", title: "GitLab", description: "Connessioni GitLab per le pipeline del progetto.", keywords: "Pipeline CI CD glab accesso istanza", control: <button type="button" className="settings-button" onClick={() => { setQuery(""); setSection("gitlab"); }}>{t("Impostazioni GitLab")}</button> },
    { id: "language", section: "general", title: "Lingua", description: "Lingua dei menu, dei messaggi e dei dialoghi.", keywords: "Italiano English", control: <div className="dialog-segments settings-segments" role="group" aria-label={t("Lingua")}>{([["it", "Italiano"], ["en", "English"]] as [Language, string][]).map(([value, label]) => <button type="button" key={value} lang={value} aria-pressed={language === value} onClick={() => setLanguage(value)}>{label}</button>)}</div> },
    { id: "theme", section: "general", title: "Tema", description: "Si applica subito e viene ricordato su questo dispositivo.", keywords: `Chiaro Scuro Automatico ${themes.map((theme) => theme.name).join(" ")}`, wide: true, control: <ThemeChoices selected={selected} onChange={onChange} /> },
    { id: "zoom", section: "general", title: "Zoom", description: t("Ingrandisce o riduce tutta l’interfaccia. Anche con {modifier} + e {modifier} -, {modifier} 0 torna al 100%.", { modifier: modifierKey }), keywords: "Ingrandisci riduci dimensione testo", modified: zoom !== defaultZoom, onReset: () => onZoomChange(defaultZoom), control: <div className="zoom-control" role="group" aria-label={t("Zoom")}><button type="button" className="icon-button" disabled={zoom <= zoomLevels[0]} onClick={() => onZoomChange(stepZoom(zoom, -1))} aria-label={t("Riduci zoom")} title={t("Riduci zoom")}><Icon name="minus" size={14} /></button><output aria-live="polite">{Math.round(zoom * 100)}%</output><button type="button" className="icon-button" disabled={zoom >= zoomLevels[zoomLevels.length - 1]} onClick={() => onZoomChange(stepZoom(zoom, 1))} aria-label={t("Aumenta zoom")} title={t("Aumenta zoom")}><Icon name="plus" size={14} /></button></div> },
    { id: "single-row-header", section: "layout", title: "Tab e azioni su una riga", description: "Tab dei repository, ricerca, Pull e Push nella stessa barra. Disattiva per tenere le azioni su una riga separata sotto le tab.", keywords: "Barra intestazione toolbar", modified: panelPreferences.singleRowHeader !== defaultPanelPreferences.singleRowHeader, onReset: () => panel("singleRowHeader", defaultPanelPreferences.singleRowHeader), control: checkbox(panelPreferences.singleRowHeader, (value) => panel("singleRowHeader", value), "Tab e azioni su una riga") },
    { id: "commit-panel-in-menu", section: "layout", title: "Pannello commit come voce del menu", description: "Sposta il pannello commit e staging accanto al menu laterale e lo apre e ripiega dalla sua voce nel menu.", keywords: "Staging barra laterale", modified: panelPreferences.commitPanelInMenu !== defaultPanelPreferences.commitPanelInMenu, onReset: () => panel("commitPanelInMenu", defaultPanelPreferences.commitPanelInMenu), control: checkbox(panelPreferences.commitPanelInMenu, (value) => panel("commitPanelInMenu", value), "Pannello commit come voce del menu") },
    { id: "compact-graph", section: "graph", title: "Grafo compatto", description: "Righe più basse nel grafo dei commit, per vederne di più.", keywords: "Densità righe", modified: panelPreferences.compactGraph !== defaultPanelPreferences.compactGraph, onReset: () => panel("compactGraph", defaultPanelPreferences.compactGraph), control: checkbox(panelPreferences.compactGraph, (value) => panel("compactGraph", value), "Grafo compatto") },
    graphRow("timeSeparators", "Separatori di tempo", "Linee tra i commit di giorni, settimane e mesi diversi.", "Date periodi"),
    graphRow("hover", "Evidenzia il branch al passaggio", "Col mouse su un commit, il suo branch resta in evidenza e il resto del grafo si attenua.", "Hover mouse attenua"),
    graphRow("refLinks", "Collega le etichette ai nodi", "Una linea nel colore del branch unisce l’etichetta al suo commit.", "Branch tag colonna"),
    graphRow("fuseRemotes", "Unisci branch locale e remoto", "Un’unica etichetta quando il branch locale e quello remoto puntano allo stesso commit.", "Origin remote sincronizzato"),
    { id: "syntax-highlighting", section: "editor", title: "Syntax highlighting", description: "Distingue gli elementi del codice con colori diversi.", keywords: "Colori evidenziazione", modified: editorPreferences.syntaxHighlighting !== defaultEditorPreferences.syntaxHighlighting, onReset: () => editor("syntaxHighlighting", defaultEditorPreferences.syntaxHighlighting), control: checkbox(editorPreferences.syntaxHighlighting, (value) => editor("syntaxHighlighting", value), "Syntax highlighting") },
    { id: "line-numbers", section: "editor", title: "Numeri di riga", description: "Mostra i riferimenti alle righe nel codice e nei diff.", keywords: "Righe", modified: editorPreferences.lineNumbers !== defaultEditorPreferences.lineNumbers, onReset: () => editor("lineNumbers", defaultEditorPreferences.lineNumbers), control: checkbox(editorPreferences.lineNumbers, (value) => editor("lineNumbers", value), "Numeri di riga") },
    { id: "accounts", section: "accounts", title: "Account Git", description: "Identità e chiavi SSH usate per i commit.", keywords: "Autore nome email chiave SSH", control: <button type="button" className="settings-button" onClick={() => { setQuery(""); setSection("accounts"); }}>{t("Gestisci account")}</button> },
  ];
  const searching = query.trim() !== "";
  const matches = searching ? rows.filter((row) => matchesSearch(query, [t(row.title), t(row.description), t(row.keywords), t(settingsSections.find((item) => item.id === row.section)!.label)])) : [];
  const count = (id: SettingsSection) => matches.filter((row) => row.section === id).length;

  const renderRow = (row: SettingRow) => <div className={`setting-row${row.wide ? " setting-row-wide" : ""}${row.modified ? " is-modified" : ""}`} key={row.id} data-setting={row.id}>
    <span className="setting-text"><strong><Highlighted text={t(row.title)} query={query} /></strong><small><Highlighted text={t(row.description)} query={query} /></small></span>
    <span className="setting-control">{row.modified && row.onReset && <button type="button" className="icon-button setting-reset" onClick={row.onReset} aria-label={t("Ripristina valore predefinito di {name}", { name: t(row.title) })} title={t("Ripristina valore predefinito")}><Icon name="undo-2" size={13} /></button>}{row.control}</span>
  </div>;
  const current = settingsSections.find((item) => item.id === section)!;
  const choose = (id: SettingsSection) => { setQuery(""); setSection(id); };

  return <dialog ref={dialog} className="theme-settings" aria-labelledby="theme-settings-title" onCancel={(event) => { event.preventDefault(); onClose(); }} onKeyDown={(event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") { event.preventDefault(); search.current?.focus(); search.current?.select(); }
  }}>
    <header><h2 id="theme-settings-title"><Icon name="settings-2" size={15} />{t("Settings")}</h2><button className="icon-button" onClick={onClose} aria-label={t("Chiudi impostazioni")} title={t("Chiudi impostazioni")}><Icon name="x" /></button></header>
    <div className="settings-body">
      <div className="settings-sidebar">
        <label className="settings-search"><Icon name="search" size={13} /><input ref={search} type="search" value={query} placeholder={t("Cerca impostazioni")} aria-label={t("Cerca impostazioni")} aria-controls="settings-section-panel" autoComplete="off" spellCheck={false} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => {
          if (event.key === "Escape" && query) { event.preventDefault(); event.stopPropagation(); setQuery(""); }
        }} /></label>
        <nav className="settings-navigation" role="tablist" aria-label={t("Sezioni impostazioni")} aria-orientation="vertical" onKeyDown={(event) => {
          if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
          const index = settingsSections.findIndex((item) => item.id === section);
          const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : Math.max(0, Math.min(tabs.length - 1, index + (["ArrowUp", "ArrowLeft"].includes(event.key) ? -1 : 1)));
          choose(settingsSections[next].id); tabs[next]?.focus();
        }}>{settingsSections.map((item, index) => <Fragment key={item.id}>{item.group !== settingsSections[index - 1]?.group && <span className="settings-nav-group" role="presentation">{t(item.group)}</span>}<button type="button" id={`settings-tab-${item.id}`} role="tab" aria-selected={!searching && section === item.id} aria-controls="settings-section-panel" tabIndex={section === item.id ? 0 : -1} className={searching && !count(item.id) ? "settings-tab-empty" : undefined} onClick={() => choose(item.id)}><Icon name={item.icon} size={15} /><span>{t(item.label)}</span>{searching && count(item.id) > 0 && <span className="settings-tab-count">{count(item.id)}</span>}</button></Fragment>)}</nav>
      </div>
      <section className="settings-content" id="settings-section-panel" role={searching ? "region" : "tabpanel"} aria-label={searching ? t("Risultati della ricerca") : undefined} aria-labelledby={searching ? undefined : `settings-tab-${section}`} tabIndex={0}>
        {searching ? matches.length ? settingsSections.filter((item) => count(item.id)).map((item) => <Fragment key={item.id}>
          <h3 className="settings-result-heading"><Icon name={item.icon} size={13} />{t(item.label)}</h3>
          <div className="settings-group">{matches.filter((row) => row.section === item.id).map(renderRow)}</div>
        </Fragment>) : <p className="settings-empty" role="status">{t("Nessuna impostazione corrisponde a «{query}».", { query: query.trim() })}</p>
        : section === "gitlab" ? open ? <GitLabSettings /> : null
        : section === "accounts" ? <GitAccountSettings accounts={gitAccounts} onChange={onGitAccountsChange} current={currentGitAccount} />
        : <><div className="settings-page-heading"><h3>{t(current.label)}</h3><p>{t(current.description)}</p></div><div className="settings-group">{rows.filter((row) => row.section === section).map(renderRow)}</div></>}
      </section>
    </div>
  </dialog>;
}
