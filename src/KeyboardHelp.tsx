import { useI18n } from "./i18n";
import { useEffect, useId, useRef } from "react";
import { ignoresShortcuts } from "./keyboard";
import { Icon } from "./WorkspaceControls";
import "./KeyboardHelp.css";

export default function KeyboardHelp() {
  const { t } = useI18n();
  const titleId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (!trigger.current?.offsetParent || event.defaultPrevented || event.key !== "?" || event.metaKey || event.ctrlKey || event.altKey || ignoresShortcuts(event.target) || event.repeat) return;
      event.preventDefault(); dialog.current?.showModal();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);
  return <><button ref={trigger} className="keyboard-help-trigger" onClick={() => dialog.current?.showModal()} aria-label={t("shortcuts.title")} title={t("shortcuts.titleWithKey")}><Icon name="keyboard" size={20} /></button><dialog className="keyboard-help" ref={dialog} aria-labelledby={titleId}><header><h2 id={titleId}>{t("shortcuts.title")}</h2><form method="dialog"><button aria-label={t("shortcuts.close")} title={t("shortcuts.close")}><Icon name="x" size={14} /></button></form></header><p>{t("shortcuts.intro")}</p><dl>
    <div><dt>{t("shortcuts.keys.arrows")}</dt><dd>{t("shortcuts.previousNextItem")}</dd></div>
    <div><dt>⌘ / Ctrl + F</dt><dd>{t("shortcuts.searchCommits")}</dd></div>
    <div><dt>Ctrl + Tab / Ctrl + Shift + Tab</dt><dd>{t("shortcuts.nextPreviousRepository")}</dd></div>
    <div><dt>⌘ / Ctrl + N</dt><dd>{t("shortcuts.newRepositoryTab")}</dd></div>
    <div><dt>⌘ / Ctrl + W</dt><dd>{t("shortcuts.closeRepositoryTab")}</dd></div>
    <div><dt>Home / End · ⌘+↑ / ↓</dt><dd>{t("shortcuts.firstLastItem")}</dd></div>
    <div><dt>→ / L</dt><dd>{t("shortcuts.openFirstFile")}</dd></div>
    <div><dt>← / H</dt><dd>{t("pipelines.returnToGraph")}</dd></div>
    <div><dt>Esc</dt><dd>{t("shortcuts.closeDiff")}</dd></div>
    <div><dt>Esc</dt><dd>{t("shortcuts.clearCommitSelection")}</dd></div>
    <div><dt>Tab · ↑ / ↓ / ← / → · Home / End</dt><dd>{t("shortcuts.resizePanels")}</dd></div>
    <div><dt>⌘ / Ctrl + 1 / 2</dt><dd>{t("shortcuts.switchGraphFiles")}</dd></div>
    <div><dt>Alt + ↑ / ↓</dt><dd>{t("shortcuts.previousNextHunk")}</dd></div>
    <div><dt>⌘ / Ctrl + click</dt><dd>{t("shortcuts.toggleFileSelection")}</dd></div>
    <div><dt>Shift + click / ↑ / ↓</dt><dd>{t("shortcuts.selectFileRange")}</dd></div>
    <div><dt>S / U</dt><dd>{t("shortcuts.stageSelected")}</dd></div>
    <div><dt>⌘ / Ctrl + Shift + S / U</dt><dd>{t("shortcuts.stageAll")}</dd></div>
    <div><dt>{t("shortcuts.keys.commit")}</dt><dd>{t("shortcuts.createCommit")}</dd></div>
    <div><dt>⌘ / Ctrl + Shift + M</dt><dd>{t("shortcuts.focusCommitSummary")}</dd></div>
    <div><dt>{t("shortcuts.keys.tabEnter")}</dt><dd>{t("shortcuts.moveFocus")}</dd></div>
    <div><dt>Ctrl + `</dt><dd>{t("shortcuts.toggleTerminal")}</dd></div>
    <div><dt>⌘ / Ctrl + + / - / 0</dt><dd>{t("shortcuts.zoom")}</dd></div>
    <div><dt>⌘ / Ctrl + Z · ⌘ / Ctrl + Shift + Z</dt><dd>{t("shortcuts.undoRedo")}</dd></div>
    <div><dt>⌘ / Ctrl + P</dt><dd>{t("shortcuts.openPalette")}</dd></div>
    <div><dt>?</dt><dd>{t("shortcuts.showGuide")}</dd></div>
  </dl><p>{t("shortcuts.stagingNote")}</p></dialog></>;
}
