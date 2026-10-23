import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import type { KeyboardEvent } from "react";

export type TerminalTab = { key: number; state: "starting" | "running" | "exited" | "error" };

/** Chrome-style session tabs: the close button sits on the tab, next to its name. */
export default function TerminalTabs({ sessions, selected, closing, onSelect, onClose, onAdd }: {
  sessions: TerminalTab[]; selected: number | null; closing: boolean;
  onSelect: (key: number) => void; onClose: (session: TerminalTab) => void; onAdd: () => void;
}) {
  const { t } = useI18n();
  const limitReached = sessions.length >= 32;
  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.ctrlKey || event.metaKey || event.altKey || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    const target = event.key === "Home" ? 0 : event.key === "End" ? sessions.length - 1 : (index + (event.key === "ArrowLeft" ? -1 : 1) + sessions.length) % sessions.length;
    onSelect(sessions[target].key);
    event.currentTarget.parentElement?.parentElement?.querySelectorAll<HTMLElement>('[role="tab"]')[target]?.focus({ preventScroll: true });
  };
  return <div className="terminal-tabs" role="tablist" aria-label={t("terminal.sessions")}>
    {sessions.map((session, index) => {
      const reason = closing ? t("terminal.closing") : session.state === "starting" ? t("terminal.waitForOpen") : undefined;
      return <div className="terminal-tab" data-active={selected === session.key} data-state={session.state} key={session.key}>
        <button type="button" role="tab" aria-selected={selected === session.key} tabIndex={selected === session.key ? 0 : -1} title={t("terminal.switchTo", { number: session.key })} onClick={() => onSelect(session.key)} onKeyDown={(event) => move(event, index)}>
          <Icon name="terminal" size={12} /><span>{t("terminal.title")} {session.key}</span>
          {session.state === "exited" ? <small>{t("terminal.exited")}</small> : session.state === "error" ? <small>{t("activity.status.failed")}</small> : null}
        </button>
        <button type="button" className="icon-button close-terminal-tab" aria-label={t("terminal.closeTab", { number: session.key })} title={reason ?? t("terminal.closeTab", { number: session.key })} disabled={!!reason} onClick={() => onClose(session)}><Icon name="x" size={12} /></button>
      </div>;
    })}
    <button type="button" className="icon-button terminal-tab-add" title={closing ? t("terminal.closing") : limitReached ? t("terminal.limitReached") : t("terminal.new")} aria-label={t("terminal.new")} disabled={closing || limitReached} onClick={onAdd}><Icon name="plus" size={14} /></button>
  </div>;
}
