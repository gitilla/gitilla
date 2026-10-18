import { useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import ResizeHandle from "./ResizeHandle";
import { useLayoutValue } from "./LayoutPreferences";
import type { Command } from "./CommandPalette";
import ActivityLog from "./ActivityLog";
import ConfirmDialog from "./ConfirmDialog";
import Skeleton from "./Skeleton";
import { showToast } from "./Toasts";
import { Icon } from "./WorkspaceControls";
import { useI18n } from "./i18n";
import "@xterm/xterm/css/xterm.css";
import "./TerminalPanel.css";

type Session = { key: number; id?: number; state: "starting" | "running" | "exited" | "error" };
type Output = { kind: "data"; data: number[] } | { kind: "exit" } | { kind: "error"; data: string };

function TerminalSession({ path, selected, onState }: { path: string; selected: boolean; onState: (state: Session["state"], id?: number) => void }) {
  const { t } = useI18n();
  const container = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const notify = useRef(onState);
  notify.current = onState;
  const [starting, setStarting] = useState(true);
  const localize = useRef(t); localize.current = t;
  useEffect(() => { Terminal.strings.promptLabel = t("Input terminale"); terminal.current?.textarea?.setAttribute("aria-label", t("Input terminale")); Terminal.strings.tooMuchOutput = t("Output abbondante: esplora le righe del terminale per leggerlo."); }, [t]);
  useEffect(() => {
    let disposed = false;
    let exited = false;
    let id: number | undefined;
    let writes = Promise.resolve();
    const term = new Terminal({ cursorBlink: true, fontSize: 13, fontWeight: 400, fontWeightBold: 600, fontFamily: getComputedStyle(container.current!).getPropertyValue("--mono").trim(), scrollback: 5000, screenReaderMode: true, disableStdin: true });
    const fit = new FitAddon();
    terminal.current = term;
    term.loadAddon(fit);
    term.open(container.current!);
    const report = (reason: unknown) => { if (!disposed) showToast({ text: localize.current("Errore terminale: {error}", { error: String(reason) }), error: true }); };
    const resize = () => {
      if (!container.current?.clientWidth || !container.current.clientHeight) return;
      fit.fit();
      if (id !== undefined && !exited) void invoke("terminal_resize", { id, cols: term.cols, rows: term.rows }).catch(report);
    };
    const applyTheme = () => {
      const swatch = document.createElement("span");
      swatch.style.position = "absolute"; swatch.style.visibility = "hidden";
      container.current!.append(swatch);
      const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d")!;
      const color = (token: string) => {
        swatch.style.color = `var(--${token})`;
        context.clearRect(0, 0, 1, 1); context.fillStyle = getComputedStyle(swatch).color; context.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
        return `rgba(${r},${g},${b},${a / 255})`;
      };
      term.options.theme = { background: color("bg"), foreground: color("text"), cursor: color("text"), selectionBackground: color("selected"), selectionForeground: color("text"), black: color("bg"), red: color("red"), green: color("green"), yellow: color("yellow"), blue: color("blue"), magenta: color("purple"), cyan: color("cyan"), white: color("text"), brightBlack: color("muted"), brightRed: color("red"), brightGreen: color("green"), brightYellow: color("yellow"), brightBlue: color("blue"), brightMagenta: color("purple"), brightCyan: color("cyan"), brightWhite: color("text") };
      swatch.remove();
      resize();
    };
    applyTheme();
    const themeObserver = new MutationObserver(applyTheme);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    void document.fonts.ready.then(() => { if (!disposed) resize(); });
    const output = new Channel<Output>();
    output.onmessage = (event) => {
      if (disposed) return;
      if (event.kind === "data") term.write(new Uint8Array(event.data));
      if (event.kind === "error") report(event.data);
      if (event.kind === "exit") { exited = true; term.options.disableStdin = true; notify.current("exited", id); }
    };
    void invoke<number>("terminal_open", { path, cols: term.cols, rows: term.rows, output }).then((value) => {
      id = value;
      if (disposed) { void invoke("terminal_close", { id, confirmed: true }).catch(report); return; }
      setStarting(false);
      term.options.disableStdin = exited;
      notify.current(exited ? "exited" : "running", id);
      resize();
      if (container.current?.clientWidth) term.focus();
    }).catch((reason) => { if (!disposed) { setStarting(false); report(reason); notify.current("error"); } });
    const input = term.onData((data) => {
      if (id === undefined || exited) return;
      // Keep pasted input in order and below the native command payload limit.
      for (let offset = 0; offset < data.length;) {
        let end = Math.min(offset + 8192, data.length);
        if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--;
        const chunk = data.slice(offset, end);
        writes = writes.then(() => disposed || exited ? undefined : invoke<void>("terminal_write", { id, data: chunk })).catch(report);
        offset = end;
      }
    });
    const close = () => {
      disposed = true;
      if (id !== undefined) void invoke("terminal_close", { id, confirmed: true }).catch(() => {});
    };
    window.addEventListener("beforeunload", close);
    const observer = new ResizeObserver(resize);
    observer.observe(container.current!);
    return () => {
      close(); window.removeEventListener("beforeunload", close);
      observer.disconnect(); themeObserver.disconnect(); input.dispose(); term.dispose(); terminal.current = null;
    };
  }, [path]);
  useEffect(() => { if (selected) terminal.current?.focus(); }, [selected]);
  return <div className="terminal-session" hidden={!selected}>
    <div className="terminal-screen" ref={container} />
    {starting && <Skeleton rows={3} label={t("Apertura terminale…")} className="terminal-starting" />}
  </div>;
}

export default function TerminalPanel({ path, visible, active, view, onViewChange, onHide, onRefresh, refreshRevision, busy, onCommandsChange, onLiveCount }: { path: string; visible: boolean; active: boolean; view: "terminal" | "activity"; onViewChange: (view: "terminal" | "activity") => void; onHide: () => void; onRefresh: () => void; refreshRevision: number; busy: boolean; onCommandsChange: (commands: Command[]) => void; onLiveCount: (count: number) => void }) {
  const { t } = useI18n();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [height, setHeight] = useLayoutValue("terminalSize");
  const [expanded, setExpanded] = useState(false);
  const [closing, setClosing] = useState(false);
  const [pendingClose, setPendingClose] = useState<Session[] | null>(null);
  const next = useRef(1);
  const initialized = useRef(false);
  const refresh = useRef(onRefresh); refresh.current = onRefresh;
  const liveCount = sessions.filter((session) => ["starting", "running"].includes(session.state)).length;
  useEffect(() => { onLiveCount(liveCount); }, [liveCount, onLiveCount]);
  const liveReporter = useRef(onLiveCount); liveReporter.current = onLiveCount;
  useEffect(() => () => liveReporter.current(0), []);
  function add() {
    initialized.current = true;
    const key = next.current++;
    setSessions((value) => [...value, { key, state: "starting" }]); setSelected(key); onViewChange("terminal");
  }
  async function close(targets: Session[]) {
    setClosing(true);
    try {
      for (const session of targets) {
        if (session.id !== undefined) await invoke("terminal_close", { id: session.id, confirmed: true });
        setSessions((value) => value.filter((entry) => entry.key !== session.key));
      }
      setPendingClose(null); refresh.current();
    } catch (error) { showToast({ text: t("Errore terminale: {error}", { error: String(error) }), error: true }); }
    finally { setClosing(false); }
  }
  useEffect(() => {
    if (selected !== null && !sessions.some((session) => session.key === selected)) setSelected(sessions[sessions.length - 1]?.key ?? null);
  }, [sessions, selected]);
  useEffect(() => {
    if (visible && view === "terminal" && !initialized.current) { add(); }
  }, [visible, view]);
  const current = sessions.find((session) => session.key === selected);
  const closeReason = busy ? t("Completa l’operazione Git o risolvi i conflitti prima di terminare i terminali.") : closing ? t("Chiusura terminali in corso.") : !sessions.length ? t("Nessun terminale aperto.") : sessions.some((session) => session.state === "starting") ? t("Attendi l’apertura del terminale.") : undefined;
  useEffect(() => {
    const reason = closeReason;
    onCommandsChange([
      { id: "terminal:new", label: t("Nuovo terminale"), icon: "plus", disabled: closing || sessions.length >= 32, disabledReason: t(closing ? "Chiusura terminali in corso." : "Limite di 32 terminali raggiunto."), run: add },
      { id: "terminal:close", label: t("Termina terminale"), icon: "trash-2", danger: true, disabled: !!reason || !current, disabledReason: reason ?? t("Nessun terminale aperto."), run: () => current && setPendingClose([current]) },
      { id: "terminal:close-all", label: t("Termina tutti"), icon: "trash-2", danger: true, disabled: !!reason, disabledReason: reason, run: () => setPendingClose(sessions) },
      { id: "terminal:expand", label: t(expanded ? "Riduci pannello strumenti" : "Espandi pannello strumenti"), icon: expanded ? "minimize-2" : "maximize-2", run: () => setExpanded((value) => !value) },
      ...sessions.map((session): Command => ({ id: `terminal:select:${session.key}`, label: t("Passa al terminale {number}", { number: session.key }), icon: "terminal", run: () => { setSelected(session.key); onViewChange("terminal"); } })),
    ]);
  }, [sessions, selected, expanded, closing, closeReason, t, onCommandsChange, onViewChange]);
  return <><ResizeHandle className="terminal-resizer" label={t("Altezza pannello strumenti")} orientation="horizontal" value={height} min={20} max={80} onChange={setHeight} reverse hidden={!visible || expanded} /><section style={{ flexBasis: `${height}%` }} className={`terminal-panel${expanded ? " terminal-expanded" : ""}`} hidden={!visible} aria-label={t("Strumenti repository")} onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) refresh.current(); }}>
    <header className="terminal-header">
      <div className="tool-views" role="group" aria-label={t("Pannelli strumenti")}>
        <button type="button" aria-pressed={view === "terminal"} onClick={() => onViewChange("terminal")}><Icon name="terminal" />{t("Terminale")}</button>
        <button type="button" aria-pressed={view === "activity"} onClick={() => onViewChange("activity")}><Icon name="list-filter" />{t("Registro attività")}</button>
      </div>
      <div className="terminal-tabs" role="group" aria-label={t("Sessioni terminale")} hidden={view !== "terminal"}>
        {sessions.map((session) => <button type="button" key={session.key} aria-pressed={selected === session.key} onClick={() => setSelected(session.key)}>{t("Terminale")} {session.key}{session.state === "exited" ? ` · ${t("Terminato")}` : session.state === "error" ? ` · ${t("Non riuscito")}` : ""}</button>)}
      </div>
      {view === "terminal" ? <>
        <button className="icon-button" title={closing ? t("Chiusura terminali in corso.") : sessions.length >= 32 ? t("Limite di 32 terminali raggiunto.") : t("Nuovo terminale")} aria-label={t("Nuovo terminale")} disabled={closing || sessions.length >= 32} onClick={add}><Icon name="plus" /></button>
        <button className="icon-button terminal-danger" title={closeReason ?? t("Termina terminale")} aria-label={t("Termina terminale")} disabled={!!closeReason || !current} onClick={() => current && setPendingClose([current])}><Icon name="trash-2" /></button>
        <button type="button" className="terminal-danger" title={closeReason} disabled={!!closeReason} onClick={() => setPendingClose(sessions)}>{t("Termina tutti")}</button>
      </> : <span className="terminal-toolbar-spacer" />}
      <button className="icon-button" title={t(expanded ? "Riduci pannello strumenti" : "Espandi pannello strumenti")} aria-label={t(expanded ? "Riduci pannello strumenti" : "Espandi pannello strumenti")} aria-pressed={expanded} onClick={() => setExpanded((value) => !value)}><Icon name={expanded ? "minimize-2" : "maximize-2"} /></button>
      <button className="icon-button" title={t("Nascondi pannello strumenti")} aria-label={t("Nascondi pannello strumenti")} onClick={onHide}><Icon name="minus" /></button>
    </header>
    <ActivityLog path={path} visible={visible && active && view === "activity"} refreshRevision={refreshRevision} />
    {!sessions.length && view === "terminal" && <div className="terminal-empty"><button type="button" onClick={add}>{t("Nuovo terminale")}</button></div>}
    {sessions.map((session) => <TerminalSession key={session.key} path={path} selected={visible && active && view === "terminal" && selected === session.key} onState={(state, id) => {
      setSessions((value) => value.map((entry) => entry.key === session.key ? { ...entry, state, id } : entry));
      if (state === "exited") refresh.current();
    }} />)}
  </section>
  {pendingClose && active && <ConfirmDialog title={t("Terminare i terminali selezionati?")} description={t("I processi verranno interrotti e l’output delle sessioni selezionate verrà perso. L’operazione non può essere annullata.")} confirm={t("Termina")} busy={closing || busy} onConfirm={() => void close(pendingClose)} onClose={() => setPendingClose(null)} />}
  </>;
}
