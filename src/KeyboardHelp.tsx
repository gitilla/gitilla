import { StartTour } from "./FeatureTour";
import { useI18n } from "./i18n";
import { useContext, useEffect, useId, useRef } from "react";
import { altKey, controlKey, ignoresShortcuts, isMac, modifierKey } from "./keyboard";
import { Icon } from "./WorkspaceControls";
import "./KeyboardHelp.css";

type Shortcut = [keys: string, description: string];

export default function KeyboardHelp() {
  const startTour = useContext(StartTour);
  const { t } = useI18n();
  const titleId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (
        !trigger.current?.offsetParent ||
        event.defaultPrevented ||
        event.key !== "?" ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        ignoresShortcuts(event.target) ||
        event.repeat
      )
        return;
      event.preventDefault();
      dialog.current?.showModal();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);
  const mod = `${modifierKey} + `,
    ctrl = `${controlKey} + `,
    click = t("shortcuts.keys.click");
  // Grouped by area; only the modifier of the current platform is shown.
  const groups: [title: string, shortcuts: Shortcut[]][] = [
    [
      t("shortcuts.group.general"),
      [
        [`${mod}P`, t("shortcuts.openPalette")],
        [`${mod}1 / 2`, t("shortcuts.switchGraphFiles")],
        [`${mod}N`, t("shortcuts.newRepositoryTab")],
        [`${mod}W`, t("shortcuts.closeRepositoryTab")],
        [`${mod}Shift + W`, t("shortcuts.switchWorktree")],
        [`${ctrl}Tab / ${ctrl}Shift + Tab`, t("shortcuts.nextPreviousRepository")],
        [`${ctrl}\``, t("shortcuts.toggleTerminal")],
        [`${mod}+ / - / 0`, t("shortcuts.zoom")],
        [`${mod}Z · ${mod}Shift + Z`, t("shortcuts.undoRedo")],
        ["?", t("shortcuts.showGuide")],
      ],
    ],
    [
      t("shortcuts.group.navigation"),
      [
        [t("shortcuts.keys.arrows"), t("shortcuts.previousNextItem")],
        // ⌘ + arrows is handled through the Meta key, which Windows keeps for itself.
        [isMac ? "Home / End · ⌘ + ↑ / ↓" : "Home / End", t("shortcuts.firstLastItem")],
        [t("shortcuts.keys.tabEnter"), t("shortcuts.moveFocus")],
        ["Tab · ↑ / ↓ / ← / → · Home / End", t("shortcuts.resizePanels")],
      ],
    ],
    [
      t("shortcuts.group.graph"),
      [
        [`${mod}F`, t("shortcuts.searchCommits")],
        [`${mod}${click} · Shift + ${click}`, t("shortcuts.selectMultipleCommits")],
        ["→ / L", t("shortcuts.openFirstFile")],
        ["Esc", t("shortcuts.clearCommitSelection")],
      ],
    ],
    [
      t("shortcuts.group.files"),
      [
        ["← / H", t("pipelines.returnToGraph")],
        ["Esc", t("shortcuts.closeDiff")],
        [`${altKey} + ↑ / ↓`, t("shortcuts.previousNextHunk")],
        [`${mod}F · Enter / Shift + Enter`, t("shortcuts.findInFile")],
        [`${mod}${click}`, t("shortcuts.toggleFileSelection")],
        [`Shift + ${click} / ↑ / ↓`, t("shortcuts.selectFileRange")],
        ["S / U", t("shortcuts.stageSelected")],
        [`${mod}Shift + S / U`, t("shortcuts.stageAll")],
      ],
    ],
    [
      t("shortcuts.group.commit"),
      [
        [t("shortcuts.keys.commit", { modifier: modifierKey }), t("shortcuts.createCommit")],
        [`${mod}Shift + M`, t("shortcuts.focusCommitSummary")],
      ],
    ],
  ];
  return (
    <>
      <button
        ref={trigger}
        className="keyboard-help-trigger"
        onClick={() => dialog.current?.showModal()}
        aria-label={t("shortcuts.title")}
        title={t("shortcuts.titleWithKey")}
      >
        <Icon name="keyboard" size={20} />
      </button>
      <dialog className="keyboard-help" ref={dialog} aria-labelledby={titleId}>
        <header>
          <h2 id={titleId}>{t("shortcuts.title")}</h2>
          <button
            className="tour-launch"
            onClick={() => {
              dialog.current?.close();
              startTour();
            }}
          >
            {t("tour.start")}
          </button>
          <form method="dialog">
            <button aria-label={t("shortcuts.close")} title={t("shortcuts.close")}>
              <Icon name="x" size={14} />
            </button>
          </form>
        </header>
        <p>{t("shortcuts.intro")}</p>
        <div className="keyboard-help-groups">
          {groups.map(([title, shortcuts]) => (
            <section key={title} className="keyboard-help-group">
              <h3>{title}</h3>
              <dl>
                {shortcuts.map(([keys, description]) => (
                  <div key={description}>
                    <dt>{keys}</dt>
                    <dd>{description}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
        <p>{t("shortcuts.stagingNote")}</p>
      </dialog>
    </>
  );
}
