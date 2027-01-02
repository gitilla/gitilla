import { usePull } from "./usePull";
import { useI18n } from "./i18n";
import { requestUndo } from "./UndoControls";
import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Icon } from "./WorkspaceControls";
import { showToast } from "./Toasts";
import "./PullButton.css";

export type PullMode = "fetch-all" | "merge" | "ff-only" | "rebase";
export type PullInfo = {
  branch: string;
  remotes: string[];
  upstreamRemote: string | null;
  upstreamBranch: string | null;
};
export const pullModes: { id: PullMode; label: string; description: string }[] = [
  { id: "fetch-all", label: "pull.mode.fetchAll", description: "pull.mode.fetchAllDescription" },
  { id: "merge", label: "pull.mode.merge", description: "pull.mode.mergeDescription" },
  { id: "ff-only", label: "pull.mode.ffOnly", description: "pull.mode.ffOnlyDescription" },
  { id: "rebase", label: "pull.mode.rebase", description: "pull.mode.rebaseDescription" },
];
export function readPullMode(value: string | null): PullMode {
  return pullModes.find((mode) => mode.id === value)?.id ?? "rebase";
}

// Fetch All stays available without a pullable branch (detached HEAD, missing upstream info).
export function PullMenu({
  mode,
  disabled,
  pullDisabled = false,
  onPull,
  onDefault,
}: {
  mode: PullMode;
  disabled: boolean;
  pullDisabled?: boolean;
  onPull: (mode: PullMode) => void;
  onDefault: (mode: PullMode) => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <p>{t("pull.defaultModeHint")}</p>
      {pullModes.map((item) => {
        const off = disabled || (pullDisabled && item.id !== "fetch-all");
        return (
          <div
            className={`pull-menu-row${mode === item.id ? " is-default" : ""}`}
            key={item.id}
            role="none"
          >
            <button
              className="pull-default"
              role="menuitem"
              disabled={off}
              aria-label={t("pull.setModeAsDefault", {
                mode: t(item.label),
                current: mode === item.id ? t("pull.currentSuffix") : "",
              })}
              title={mode === item.id ? t("pull.defaultMode") : t("pull.setAsDefault")}
              onClick={() => onDefault(item.id)}
            >
              <span className={`pull-default-dot${mode === item.id ? " checked" : ""}`} />
            </button>
            <button
              role="menuitem"
              disabled={off}
              title={t(item.description)}
              onClick={() => onPull(item.id)}
            >
              <span>{t(item.label)}</span>
            </button>
          </div>
        );
      })}
    </>
  );
}

export default function PullButton({
  count,
  repositoryPath,
  refreshRevision,
  operation,
  busy,
  onBusyChange,
  onRefresh,
  onConflicts,
  onFetch,
  setupOpen,
  onSetupChange,
}: {
  count?: number;
  onFetch: () => Promise<void>;
  repositoryPath: string;
  refreshRevision: number;
  operation: { current: boolean };
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onRefresh: () => void;
  onConflicts: () => void;
  setupOpen: boolean;
  onSetupChange: (open: boolean) => void;
}) {
  const { t, message } = useI18n();
  const { runPull, pullDialog } = usePull(repositoryPath);
  const menuId = useId();
  const control = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const remoteSelect = useRef<HTMLSelectElement>(null);
  const mounted = useRef(true);
  const [info, setInfo] = useState<PullInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [open, setOpen] = useState(false);
  // Opened with the mouse, focus stays on the menu itself so no row shows a focus ring; the keyboard focuses the first row.
  const openedByKeyboard = useRef(false);
  const [availabilityError, setAvailabilityError] = useState("");
  const [remote, setRemote] = useState("");
  const [targetBranch, setTargetBranch] = useState("");
  const [setupMode, setSetupMode] = useState<PullMode>("rebase");
  const [setupInfo, setSetupInfo] = useState<PullInfo | null>(null);
  const [mode, setMode] = useState<PullMode>(() => {
    try {
      return readPullMode(localStorage.getItem("gitilla.pullMode"));
    } catch {
      return "rebase";
    }
  });
  const [feedback, setFeedback] = useState<{
    kind: "success" | "conflicts" | "error";
    message: string;
    undoable?: boolean;
  } | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let active = true;
    setLoading(true);
    invoke<PullInfo>("repository_pull_info", { path: repositoryPath })
      .then((result) => {
        if (active) {
          setInfo(result);
          setAvailabilityError("");
        }
      })
      .catch((cause) => {
        if (active) {
          setInfo(null);
          setAvailabilityError(String(cause));
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [repositoryPath, refreshRevision]);
  useEffect(() => {
    if (setupOpen) remoteSelect.current?.focus();
  }, [setupOpen]);
  useEffect(() => {
    if (!open) return;
    if (openedByKeyboard.current)
      menu.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    else menu.current?.focus();
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !control.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);
  useEffect(() => {
    if (busy) setOpen(false);
  }, [busy]);
  useEffect(() => {
    if (!feedback) return;
    const title =
      feedback.kind === "conflicts"
        ? t("pull.stoppedByConflicts")
        : feedback.kind === "error"
          ? t("pull.failed")
          : t("pull.completed");
    showToast({
      title,
      text: feedback.message,
      error: feedback.kind !== "success",
      action:
        feedback.kind === "conflicts"
          ? { label: "pull.showConflictedFiles", run: onConflicts }
          : feedback.undoable
            ? { label: "undo.undo", run: () => requestUndo(repositoryPath, "pull") }
            : undefined,
    });
    setFeedback(null);
  }, [feedback, onConflicts, t]);

  function closeSetup() {
    onSetupChange(false);
    requestAnimationFrame(() => trigger.current?.focus());
  }
  async function receive(current: PullInfo, selectedMode: PullMode) {
    const result = await runPull({
      branch: current.branch,
      remote: current.upstreamRemote,
      targetBranch: current.upstreamBranch,
      mode: selectedMode,
    });
    if (!mounted.current || !result) return;
    // An up-to-date pull records no step, so Undo is offered only when there is one to take back.
    const undoable =
      result.status !== "conflicts" &&
      (await invoke<{ undo: { kind: string } | null }>("repository_undo_state", {
        path: repositoryPath,
      }).then(
        (state) => state.undo?.kind === "pull",
        () => false,
      ));
    if (!mounted.current) return;
    setFeedback({
      kind: result.status === "conflicts" ? "conflicts" : "success",
      message: result.message,
      undoable,
    });
    closeSetup();
    if (result.status === "conflicts") onConflicts();
  }
  async function pull(selectedMode: PullMode) {
    if (selectedMode === "fetch-all") {
      if (operation.current || loading) return;
      setOpen(false);
      setPending(true);
      setFeedback(null);
      try {
        await onFetch();
      } finally {
        if (mounted.current) setPending(false);
      }
      return;
    }
    if (operation.current || loading) return;
    operation.current = true;
    onBusyChange(true);
    setPending(true);
    setOpen(false);
    setFeedback(null);
    try {
      const current = await invoke<PullInfo>("repository_pull_info", { path: repositoryPath });
      if (!mounted.current) return;
      if (!current.upstreamRemote || !current.upstreamBranch) {
        setInfo(current);
        setSetupInfo(current);
        setRemote(current.remotes.includes("origin") ? "origin" : (current.remotes[0] ?? ""));
        setTargetBranch(current.branch);
        setSetupMode(selectedMode);
        onSetupChange(true);
        return;
      }
      if (
        !info ||
        info.branch !== current.branch ||
        info.upstreamRemote !== current.upstreamRemote ||
        info.upstreamBranch !== current.upstreamBranch
      ) {
        setInfo(current);
        throw new Error("pull.error.targetChanged");
      }
      await receive(current, selectedMode);
    } catch (cause) {
      if (mounted.current) setFeedback({ kind: "error", message: String(cause) });
    } finally {
      operation.current = false;
      onBusyChange(false);
      if (mounted.current) {
        setPending(false);
        onRefresh();
      }
    }
  }
  const label = t(pullModes.find((item) => item.id === mode)!.label);
  return (
    <div ref={control} className="pull-control">
      {!setupOpen && (
        <>
          <button
            ref={trigger}
            className={`pull-trigger${pending ? " pull-pending" : ""}`}
            aria-label={
              count ? `${t("pull.title")} · ${t("pull.commitsToPull", { count })}` : t("pull.title")
            }
            aria-busy={pending}
            title={
              mode === "fetch-all"
                ? label
                : message(availabilityError) ||
                  `${label}${info?.upstreamRemote && info.upstreamBranch ? ` · ${info.upstreamRemote}/${info.upstreamBranch} → ${info.branch}` : t("pull.configureUpstreamSuffix")}`
            }
            disabled={busy || loading || (!info && mode !== "fetch-all")}
            onClick={() => void pull(mode)}
          >
            <span className="sync-glyph">
              <Icon name={pending ? "refresh-cw" : "arrow-down-to-line"} />
              {!pending && !!count && (
                <span className="sync-count">{count > 99 ? "99+" : count}</span>
              )}
            </span>
            <span className="control-label">{pending ? "Pull…" : "Pull"}</span>
          </button>
          <button
            className="icon-button pull-options"
            disabled={busy || loading}
            aria-label={t("pull.options")}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-controls={menuId}
            title={t("pull.mode.label")}
            onClick={(event) => {
              openedByKeyboard.current = event.detail === 0;
              setOpen((value) => !value);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                event.stopPropagation();
                openedByKeyboard.current = true;
                setOpen(true);
              }
            }}
          >
            <Icon name="chevron-down" size={12} />
          </button>
        </>
      )}
      {open && (
        <div
          ref={menu}
          className="pull-menu"
          id={menuId}
          role="menu"
          tabIndex={-1}
          aria-label={t("pull.mode.label")}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Escape" || event.key === "Tab") {
              setOpen(false);
              if (event.key === "Escape") {
                event.preventDefault();
                trigger.current?.focus();
              }
              return;
            }
            if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const rows = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
            );
            const index = rows.indexOf(document.activeElement as HTMLButtonElement);
            rows[
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? rows.length - 1
                  : (index + (event.key === "ArrowUp" ? rows.length - 1 : 1)) % rows.length
            ]?.focus();
          }}
        >
          <PullMenu
            mode={mode}
            disabled={busy}
            pullDisabled={!info}
            onPull={(value) => void pull(value)}
            onDefault={(value) => {
              setMode(value);
              try {
                localStorage.setItem("gitilla.pullMode", value);
              } catch {
                /* The preference stays valid for this session. */
              }
            }}
          />
        </div>
      )}
      {pullDialog}
      {setupOpen && setupInfo && (
        <form
          className="pull-setup"
          aria-label={t("pull.configureUpstream")}
          aria-busy={pending}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Escape" && !operation.current) {
              event.preventDefault();
              closeSetup();
            }
          }}
          onSubmit={async (event) => {
            event.preventDefault();
            if (operation.current || !remote || !targetBranch.trim()) return;
            operation.current = true;
            onBusyChange(true);
            setPending(true);
            setFeedback(null);
            try {
              const configured = await invoke<PullInfo>("repository_configure_pull_upstream", {
                path: repositoryPath,
                branch: setupInfo.branch,
                remote,
                targetBranch: targetBranch.trim(),
              });
              if (!mounted.current) return;
              setInfo(configured);
              await receive(configured, setupMode);
            } catch (cause) {
              if (mounted.current) setFeedback({ kind: "error", message: String(cause) });
            } finally {
              operation.current = false;
              onBusyChange(false);
              if (mounted.current) {
                setPending(false);
                onRefresh();
              }
            }
          }}
        >
          <span>
            {t("pull.setUpstreamFor")} <code>{setupInfo.branch}</code>
          </span>
          {setupInfo.remotes.length ? (
            <fieldset disabled={busy || loading}>
              <select
                ref={remoteSelect}
                aria-label={t("pull.remote")}
                value={remote}
                onChange={(event) => setRemote(event.target.value)}
              >
                {setupInfo.remotes.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
              <span aria-hidden="true">/</span>
              <input
                aria-label={t("pull.upstreamBranch")}
                value={targetBranch}
                placeholder={setupInfo.branch}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setTargetBranch(event.target.value)}
              />
            </fieldset>
          ) : (
            <span className="pull-empty">{t("pull.error.noRemotes")}</span>
          )}
          <button
            className="primary"
            type="submit"
            disabled={busy || loading || !remote || !targetBranch.trim()}
          >
            {pending ? t("pull.pulling") : t("pull.setUpstreamAndPull")}
          </button>
          <button type="button" disabled={pending} onClick={closeSetup}>
            {t("common.cancel")}
          </button>
        </form>
      )}
    </div>
  );
}
