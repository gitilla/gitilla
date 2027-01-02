import { useEffect, useId, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import ResizeHandle from "./ResizeHandle";
import { useLayoutValue } from "./LayoutPreferences";
import type { Command } from "./CommandPalette";
import ActivityLog from "./ActivityLog";
import TerminalTabs from "./TerminalTabs";
import ConfirmDialog from "./ConfirmDialog";
import Skeleton from "./Skeleton";
import { showToast } from "./Toasts";
import { Icon } from "./WorkspaceControls";
import { useI18n } from "./i18n";
import "@xterm/xterm/css/xterm.css";
import "./TerminalPanel.css";

type Session = {
  key: number;
  draft?: string;
  id?: number;
  state: "starting" | "running" | "exited" | "error";
  name?: string;
};
type Output = { kind: "data"; data: number[] } | { kind: "exit" } | { kind: "error"; data: string };

function TerminalSession({
  onSettled,
  draft,
  path,
  selected,
  onState,
}: {
  onSettled: () => void;
  draft?: string;
  path: string;
  selected: boolean;
  onState: (state: Session["state"], id?: number) => void;
}) {
  const { t } = useI18n();
  const container = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const notify = useRef(onState);
  notify.current = onState;
  const [starting, setStarting] = useState(true);
  const localize = useRef(t);
  localize.current = t;
  useEffect(() => {
    Terminal.strings.promptLabel = t("terminal.input");
    terminal.current?.textarea?.setAttribute("aria-label", t("terminal.input"));
    Terminal.strings.tooMuchOutput = t("terminal.tooMuchOutput");
  }, [t]);
  useEffect(() => {
    let disposed = false;
    let exited = false;
    let id: number | undefined;
    let writes = Promise.resolve();
    // Stdin stays enabled from the start: xterm answers ConPTY's cursor-position query (ESC[6n) through the
    // same data path, and disabling it would leave the shell waiting forever. Input is queued until the
    // session id is known, so nothing is lost while the terminal opens.
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontWeight: 400,
      fontWeightBold: 600,
      fontFamily: getComputedStyle(container.current!).getPropertyValue("--mono").trim(),
      scrollback: 2000,
    });
    const fit = new FitAddon();
    terminal.current = term;
    term.loadAddon(fit);
    term.open(container.current!);
    const report = (reason: unknown) => {
      if (!disposed)
        showToast({
          text: localize.current("terminal.errorWithDetail", { error: String(reason) }),
          error: true,
        });
    };
    const resize = () => {
      if (!container.current?.clientWidth || !container.current.clientHeight) return;
      fit.fit();
      if (id !== undefined && !exited)
        void invoke("terminal_resize", { id, cols: term.cols, rows: term.rows }).catch(report);
    };
    const applyTheme = () => {
      const swatch = document.createElement("span");
      swatch.style.position = "absolute";
      swatch.style.visibility = "hidden";
      container.current!.append(swatch);
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d")!;
      const color = (token: string) => {
        swatch.style.color = `var(--${token})`;
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = getComputedStyle(swatch).color;
        context.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
        return `rgba(${r},${g},${b},${a / 255})`;
      };
      term.options.theme = {
        background: color("bg"),
        foreground: color("text"),
        cursor: color("text"),
        selectionBackground: color("selected"),
        selectionForeground: color("text"),
        black: color("bg"),
        red: color("red"),
        green: color("green"),
        yellow: color("yellow"),
        blue: color("blue"),
        magenta: color("purple"),
        cyan: color("cyan"),
        white: color("text"),
        brightBlack: color("muted"),
        brightRed: color("red"),
        brightGreen: color("green"),
        brightYellow: color("yellow"),
        brightBlue: color("blue"),
        brightMagenta: color("purple"),
        brightCyan: color("cyan"),
        brightWhite: color("text"),
      };
      swatch.remove();
      resize();
    };
    applyTheme();
    const themeObserver = new MutationObserver(applyTheme);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    void document.fonts.ready.then(() => {
      if (!disposed) resize();
    });
    let refreshTimer: number | undefined;
    let submitted = false;
    const scheduleRefresh = () => {
      window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => {
        if (!disposed) onSettled();
        submitted = false;
      }, 500);
    };
    const output = new Channel<Output>();
    output.onmessage = (event) => {
      if (disposed) return;
      if (event.kind === "data") {
        term.write(new Uint8Array(event.data));
        if (submitted || draft) scheduleRefresh();
      }
      if (event.kind === "error") report(event.data);
      if (event.kind === "exit") {
        exited = true;
        term.options.disableStdin = true;
        notify.current("exited", id);
      }
    };
    // ConPTY asks for the cursor position (ESC[6n) as soon as it starts and blocks until xterm answers.
    // That answer arrives before terminal_open resolves, so input is queued instead of dropped.
    let pending = "";
    const send = (data: string) => {
      // Keep pasted input in order and below the native command payload limit.
      for (let offset = 0; offset < data.length; ) {
        let end = Math.min(offset + 8192, data.length);
        if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--;
        const chunk = data.slice(offset, end);
        writes = writes
          .then(() =>
            disposed || exited ? undefined : invoke<void>("terminal_write", { id, data: chunk }),
          )
          .catch(report);
        offset = end;
      }
    };
    void invoke<number>("terminal_open", { path, cols: term.cols, rows: term.rows, output })
      .then((value) => {
        id = value;
        if (disposed) {
          void invoke("terminal_close", { id, confirmed: true }).catch(report);
          return;
        }
        setStarting(false);
        term.options.disableStdin = exited;
        notify.current(exited ? "exited" : "running", id);
        resize();
        // A prepared command goes only to a new shell. The user presses Enter to run it.
        if (draft && !pending && !exited && !/[\x00-\x1f\x7f]/.test(draft)) term.paste(draft);
        if (pending) {
          const queued = pending;
          pending = "";
          send(queued);
        }
        if (container.current?.clientWidth) term.focus();
      })
      .catch((reason) => {
        if (!disposed) {
          setStarting(false);
          report(reason);
          notify.current("error");
        }
      });
    const input = term.onData((data) => {
      if (exited) return;
      if (data.includes("\r")) {
        submitted = true;
        scheduleRefresh();
      }
      if (id === undefined) {
        pending += data;
        return;
      }
      send(data);
    });
    const close = () => {
      window.clearTimeout(refreshTimer);
      disposed = true;
      if (id !== undefined) void invoke("terminal_close", { id, confirmed: true }).catch(() => {});
    };
    window.addEventListener("beforeunload", close);
    const observer = new ResizeObserver(resize);
    observer.observe(container.current!);
    return () => {
      close();
      window.removeEventListener("beforeunload", close);
      observer.disconnect();
      themeObserver.disconnect();
      input.dispose();
      term.dispose();
      terminal.current = null;
    };
  }, [path]);
  useEffect(() => {
    if (selected) terminal.current?.focus();
  }, [selected]);
  return (
    <div className="terminal-session" hidden={!selected}>
      <div className="terminal-screen" ref={container} />
      {starting && (
        <Skeleton rows={3} label={t("terminal.opening")} className="terminal-starting" />
      )}
    </div>
  );
}

export default function TerminalPanel({
  draft,
  onDraftUsed,
  path,
  visible,
  active,
  view,
  onViewChange,
  onHide,
  onRefresh,
  refreshRevision,
  busy,
  onCommandsChange,
  onLiveCount,
}: {
  draft?: string | null;
  onDraftUsed?: () => void;
  path: string;
  visible: boolean;
  active: boolean;
  view: "terminal" | "activity";
  onViewChange: (view: "terminal" | "activity") => void;
  onHide: () => void;
  onRefresh: () => void;
  refreshRevision: number;
  busy: boolean;
  onCommandsChange: (commands: Command[]) => void;
  onLiveCount: (count: number) => void;
}) {
  const { t } = useI18n();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [height, setHeight] = useLayoutValue("terminalSize");
  const [expanded, setExpanded] = useState(false);
  const [closing, setClosing] = useState(false);
  const [pendingClose, setPendingClose] = useState<Session[] | null>(null);
  const next = useRef(1);
  const initialized = useRef(false);
  const refresh = useRef(onRefresh);
  refresh.current = onRefresh;
  const liveCount = sessions.filter((session) =>
    ["starting", "running"].includes(session.state),
  ).length;
  useEffect(() => {
    onLiveCount(liveCount);
  }, [liveCount, onLiveCount]);
  const liveReporter = useRef(onLiveCount);
  liveReporter.current = onLiveCount;
  useEffect(() => () => liveReporter.current(0), []);
  function add(initial?: string) {
    initialized.current = true;
    const key = next.current++;
    setSessions((value) => [...value, { key, state: "starting", draft: initial }]);
    setSelected(key);
    onViewChange("terminal");
  }
  async function close(targets: Session[]) {
    setClosing(true);
    try {
      for (const session of targets) {
        if (session.id !== undefined)
          await invoke("terminal_close", { id: session.id, confirmed: true });
        setSessions((value) => value.filter((entry) => entry.key !== session.key));
      }
      setPendingClose(null);
      refresh.current();
    } catch (error) {
      showToast({ text: t("terminal.errorWithDetail", { error: String(error) }), error: true });
    } finally {
      setClosing(false);
    }
  }
  useEffect(() => {
    if (selected !== null && !sessions.some((session) => session.key === selected))
      setSelected(sessions[sessions.length - 1]?.key ?? null);
  }, [sessions, selected]);
  useEffect(() => {
    if (draft) {
      if (sessions.length >= 32) showToast({ error: true, text: t("terminal.limitReached") });
      else add(draft);
      onDraftUsed?.();
    } else if (visible && view === "terminal" && !initialized.current) {
      add();
    }
  }, [visible, view, draft]);
  const current = sessions.find((session) => session.key === selected);
  const closeReason = busy
    ? t("terminal.finishOperationBeforeTerminate")
    : closing
      ? t("terminal.closing")
      : !sessions.length
        ? t("terminal.noneOpen")
        : sessions.some((session) => session.state === "starting")
          ? t("terminal.waitForOpen")
          : undefined;
  const sessionCloseReason = (session: Session) =>
    busy
      ? t("terminal.finishOperationBeforeTerminate")
      : closing
        ? t("terminal.closing")
        : session.state === "starting"
          ? t("terminal.waitForOpen")
          : undefined;
  // A finished session closes straight from its tab; a live one still asks for confirmation.
  function requestClose(session: Session) {
    if (sessionCloseReason(session)) return;
    if (session.state === "exited" || session.state === "error") void close([session]);
    else setPendingClose([session]);
  }
  /** "Close others" keeps the chosen session and asks once for every live one that would be terminated. */
  function requestCloseOthers(session: Session) {
    const others = sessions.filter((entry) => entry.key !== session.key);
    if (!others.length) return;
    const live = others.filter((entry) => entry.state === "running" || entry.state === "starting");
    if (live.length) setPendingClose(others);
    else void close(others);
  }
  useEffect(() => {
    const reason = closeReason;
    onCommandsChange([
      {
        id: "terminal:new",
        label: t("terminal.new"),
        icon: "plus",
        disabled: closing || sessions.length >= 32,
        disabledReason: t(closing ? "terminal.closing" : "terminal.limitReached"),
        run: () => add(),
      },
      {
        id: "terminal:close",
        label: t("terminal.terminateOne"),
        icon: "trash-2",
        danger: true,
        disabled: !!reason || !current,
        disabledReason: reason ?? t("terminal.noneOpen"),
        run: () => current && requestClose(current),
      },
      {
        id: "terminal:close-all",
        label: t("terminal.terminateAll"),
        icon: "trash-2",
        danger: true,
        disabled: !!reason,
        disabledReason: reason,
        run: () => setPendingClose(sessions),
      },
      {
        id: "terminal:expand",
        label: t(expanded ? "toolsPanel.minimize" : "toolsPanel.expand"),
        icon: expanded ? "minimize-2" : "maximize-2",
        run: () => setExpanded((value) => !value),
      },
      ...sessions.map(
        (session): Command => ({
          id: `terminal:select:${session.key}`,
          label: session.name?.trim() || t("terminal.switchTo", { number: session.key }),
          icon: "terminal",
          run: () => {
            setSelected(session.key);
            onViewChange("terminal");
          },
        }),
      ),
    ]);
  }, [sessions, selected, expanded, closing, closeReason, t, onCommandsChange, onViewChange]);
  const panelId = useId();
  return (
    <>
      <ResizeHandle
        className="terminal-resizer"
        label={t("layout.toolsPanelHeight")}
        orientation="horizontal"
        value={height}
        min={20}
        max={80}
        onChange={setHeight}
        reverse
        hidden={!visible || expanded}
      />
      <section
        style={{ flexBasis: `${height}%` }}
        className={`terminal-panel${expanded ? " terminal-expanded" : ""}`}
        hidden={!visible}
        aria-label={t("repository.tools")}
        onBlurCapture={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) refresh.current();
        }}
      >
        <header className="terminal-header">
          <div className="tool-views" role="tablist" aria-label={t("toolsPanel.label")}>
            <button
              type="button"
              role="tab"
              id={`${panelId}-terminal-tab`}
              aria-controls={`${panelId}-terminal`}
              aria-selected={view === "terminal"}
              onClick={() => onViewChange("terminal")}
            >
              <Icon name="terminal" />
              {t("terminal.title")}
            </button>
            <button
              type="button"
              role="tab"
              id={`${panelId}-activity-tab`}
              aria-controls={`${panelId}-activity`}
              aria-selected={view === "activity"}
              onClick={() => onViewChange("activity")}
            >
              <Icon name="list-filter" />
              {t("activity.title")}
            </button>
          </div>
          <span className="terminal-toolbar-spacer" />
          {view === "terminal" && (
            <button
              className="icon-button terminal-danger"
              title={closeReason ?? t("terminal.terminateAll")}
              aria-label={t("terminal.terminateAll")}
              disabled={!!closeReason}
              onClick={() => setPendingClose(sessions)}
            >
              <Icon name="trash-2" />
            </button>
          )}
          <button
            className="icon-button"
            title={t(expanded ? "toolsPanel.minimize" : "toolsPanel.expand")}
            aria-label={t(expanded ? "toolsPanel.minimize" : "toolsPanel.expand")}
            aria-pressed={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            <Icon name={expanded ? "minimize-2" : "maximize-2"} />
          </button>
          <button
            className="icon-button"
            title={t("toolsPanel.hide")}
            aria-label={t("toolsPanel.hide")}
            onClick={onHide}
          >
            <Icon name="minus" />
          </button>
        </header>
        <div
          className="terminal-panel-body"
          id={`${panelId}-terminal`}
          role="tabpanel"
          aria-labelledby={`${panelId}-terminal-tab`}
          hidden={view !== "terminal"}
        >
          <TerminalTabs
            sessions={sessions}
            selected={selected}
            closing={closing}
            onSelect={setSelected}
            onClose={requestClose}
            onCloseOthers={requestCloseOthers}
            onAdd={() => add()}
            onRename={(key, name) =>
              setSessions((value) =>
                value.map((entry) =>
                  entry.key === key ? { ...entry, name: name || undefined } : entry,
                ),
              )
            }
          />
          {!sessions.length && (
            <div className="terminal-empty">
              <button type="button" onClick={() => add()}>
                {t("terminal.new")}
              </button>
            </div>
          )}
          {sessions.map((session) => (
            <TerminalSession
              onSettled={() => refresh.current()}
              draft={session.draft}
              key={session.key}
              path={path}
              selected={visible && active && view === "terminal" && selected === session.key}
              onState={(state, id) => {
                setSessions((value) =>
                  value.map((entry) =>
                    entry.key === session.key ? { ...entry, state, id } : entry,
                  ),
                );
                if (state === "exited") refresh.current();
              }}
            />
          ))}
        </div>
        <ActivityLog
          id={`${panelId}-activity`}
          labelledBy={`${panelId}-activity-tab`}
          path={path}
          visible={visible && active && view === "activity"}
          refreshRevision={refreshRevision}
        />
      </section>
      {pendingClose && active && (
        <ConfirmDialog
          title={t("terminal.terminateSelectedTitle")}
          description={t("terminal.terminateDescription")}
          confirm={t("terminal.terminate")}
          busy={closing || busy}
          onConfirm={() => void close(pendingClose)}
          onClose={() => setPendingClose(null)}
        />
      )}
    </>
  );
}
