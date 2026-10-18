import { useEffect, useRef, type CSSProperties } from "react";
import { LanguageSelector, useI18n } from "./i18n";
import { themes, type ThemeId } from "./themes";
import { Icon } from "./WorkspaceControls";
import "./ThemeSettings.css";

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

export default function ThemeSettings({ open, onClose, selected, onChange }: { open: boolean; onClose: () => void; selected: ThemeId; onChange: (id: ThemeId) => void }) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (open) {
      previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.current?.showModal();
    } else if (dialog.current?.open) {
      dialog.current.close(); previousFocus.current?.focus();
    }
  }, [open]);
  return <dialog ref={dialog} className="theme-settings" aria-labelledby="theme-settings-title" onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <header><h2 id="theme-settings-title"><Icon name="settings-2" />{t("Settings")}</h2><button className="icon-button" onClick={onClose} aria-label={t("Chiudi impostazioni")}><Icon name="x" /></button></header>
    <fieldset className="language-settings"><legend>{t("Lingua dell’app")}</legend><LanguageSelector /></fieldset>
    <ThemeChoices selected={selected} onChange={onChange} />
  </dialog>;
}
