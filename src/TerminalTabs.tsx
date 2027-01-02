import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import type { KeyboardEvent, MouseEvent } from "react";

export type TerminalTab = {
  key: number;
  state: "starting" | "running" | "exited" | "error";
  name?: string;
};

/** Chrome-style session tabs: the close button sits on the tab, next to its name. */
export default function TerminalTabs({
  sessions,
  selected,
  closing,
  onSelect,
  onClose,
  onCloseOthers,
  onAdd,
  onRename,
}: {
  sessions: TerminalTab[];
  selected: number | null;
  closing: boolean;
  onSelect: (key: number) => void;
  onClose: (session: TerminalTab) => void;
  onCloseOthers: (session: TerminalTab) => void;
  onAdd: () => void;
  onRename: (key: number, name: string) => void;
}) {
  const { t } = useI18n();
  const limitReached = sessions.length >= 32;
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const [menu, setMenu] = useState<{ key: number; left: number; top: number } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const label = (session: TerminalTab) =>
    session.name?.trim() || `${t("terminal.title")} ${session.key}`;
  useEffect(() => {
    if (editing === null) return;
    input.current?.focus();
    input.current?.select();
  }, [editing]);
  useEffect(() => {
    if (!menu) return;
    popover.current?.focus({ preventScroll: true });
    const close = (event: Event) => {
      if (!(event.target instanceof Node && popover.current?.contains(event.target))) setMenu(null);
    };
    const dismiss = () => setMenu(null);
    const keys = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setMenu(null);
    };
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("keydown", keys, true);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      document.removeEventListener("pointerdown", close, true);
      document.removeEventListener("keydown", keys, true);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [menu]);
  function startRename(session: TerminalTab) {
    setMenu(null);
    setEditing(session.key);
    setDraft(session.name ?? label(session));
  }
  function commit() {
    if (editing === null) return;
    const name = draft.trim();
    // An empty name (or the default one) restores the "Terminal N" label.
    onRename(editing, name === `${t("terminal.title")} ${editing}` ? "" : name);
    setEditing(null);
  }
  /** Right click opens the tab menu, like the branch and file menus elsewhere in the app. */
  function openMenu(event: MouseEvent, session: TerminalTab) {
    event.preventDefault();
    event.stopPropagation();
    onSelect(session.key);
    const width = 200;
    setMenu({
      key: session.key,
      left: Math.max(8, Math.min(event.clientX, window.innerWidth - width - 8)),
      top: event.clientY,
    });
  }
  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    const target =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? sessions.length - 1
          : (index + (event.key === "ArrowLeft" ? -1 : 1) + sessions.length) % sessions.length;
    onSelect(sessions[target].key);
    event.currentTarget.parentElement?.parentElement
      ?.querySelectorAll<HTMLElement>('[role="tab"]')
      [target]?.focus({ preventScroll: true });
  };
  const menuSession = menu ? sessions.find((session) => session.key === menu.key) : undefined;
  const menuReason = menuSession
    ? closing
      ? t("terminal.closing")
      : menuSession.state === "starting"
        ? t("terminal.waitForOpen")
        : undefined
    : undefined;
  return (
    <div className="terminal-tabs" role="tablist" aria-label={t("terminal.sessions")}>
      {sessions.map((session, index) => {
        const reason = closing
          ? t("terminal.closing")
          : session.state === "starting"
            ? t("terminal.waitForOpen")
            : undefined;
        const isEditing = editing === session.key;
        return (
          <div
            className="terminal-tab"
            data-active={selected === session.key}
            data-state={session.state}
            data-editing={isEditing || undefined}
            key={session.key}
            onContextMenu={(event) => openMenu(event, session)}
          >
            {isEditing ? (
              <input
                ref={input}
                className="terminal-tab-rename"
                value={draft}
                aria-label={t("terminal.renameLabel", { number: session.key })}
                onChange={(event) => setDraft(event.target.value)}
                onBlur={commit}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key === "Enter") {
                    event.preventDefault();
                    commit();
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    setEditing(null);
                  }
                }}
              />
            ) : (
              <button
                type="button"
                role="tab"
                aria-selected={selected === session.key}
                tabIndex={selected === session.key ? 0 : -1}
                title={t("terminal.renameHint")}
                onClick={() => onSelect(session.key)}
                onDoubleClick={() => startRename(session)}
                onKeyDown={(event) => {
                  if (event.key === "F2") {
                    event.preventDefault();
                    event.stopPropagation();
                    startRename(session);
                    return;
                  }
                  if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                    event.preventDefault();
                    event.stopPropagation();
                    const bounds = event.currentTarget.getBoundingClientRect();
                    openMenu(
                      {
                        preventDefault() {},
                        stopPropagation() {},
                        clientX: bounds.left + 12,
                        clientY: bounds.bottom,
                      } as MouseEvent,
                      session,
                    );
                    return;
                  }
                  move(event, index);
                }}
              >
                <Icon name="terminal" size={12} />
                <span>{label(session)}</span>
                {session.state === "exited" ? (
                  <small>{t("terminal.exited")}</small>
                ) : session.state === "error" ? (
                  <small>{t("activity.status.failed")}</small>
                ) : null}
              </button>
            )}
            <button
              type="button"
              className="icon-button close-terminal-tab"
              aria-label={t("terminal.closeTab", { number: session.key })}
              title={reason ?? t("terminal.closeTab", { number: session.key })}
              disabled={!!reason}
              onClick={() => onClose(session)}
            >
              <Icon name="x" size={12} />
            </button>
          </div>
        );
      })}
      <button
        type="button"
        className="icon-button terminal-tab-add"
        title={
          closing
            ? t("terminal.closing")
            : limitReached
              ? t("terminal.limitReached")
              : t("terminal.new")
        }
        aria-label={t("terminal.new")}
        disabled={closing || limitReached}
        onClick={onAdd}
      >
        <Icon name="plus" size={14} />
      </button>
      {menu &&
        menuSession &&
        createPortal(
          <div
            ref={popover}
            className="terminal-tab-menu"
            role="menu"
            aria-label={t("terminal.menu.label", { name: label(menuSession) })}
            tabIndex={-1}
            style={{ left: menu.left, top: menu.top }}
            onContextMenu={(event) => event.preventDefault()}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Escape") {
                event.preventDefault();
                setMenu(null);
              }
            }}
          >
            <button type="button" role="menuitem" onClick={() => startRename(menuSession)}>
              <Icon name="square-pen" size={14} />
              {t("terminal.menu.rename")}
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={!!menuReason}
              title={menuReason}
              onClick={() => {
                setMenu(null);
                onClose(menuSession);
              }}
            >
              <Icon name="x" size={14} />
              {t("terminal.menu.close")}
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={closing || sessions.length < 2}
              onClick={() => {
                setMenu(null);
                onCloseOthers(menuSession);
              }}
            >
              <Icon name="trash-2" size={14} />
              {t("terminal.menu.closeOthers")}
            </button>
            <hr />
            <button
              type="button"
              role="menuitem"
              disabled={closing || limitReached}
              onClick={() => {
                setMenu(null);
                onAdd();
              }}
            >
              <Icon name="plus" size={14} />
              {t("terminal.menu.new")}
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
}
