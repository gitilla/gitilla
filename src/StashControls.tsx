import { useEffect, useId, useRef, useState } from "react";
import Skeleton from "./Skeleton";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { GraphVisibilityButton, Icon } from "./WorkspaceControls";
import { showToast } from "./Toasts";
import { nextItemIndex } from "./keyboard";
import type { WorktreeChanges } from "./worktree";
import "./StashControls.css";
import { LayoutDetails } from "./LayoutPreferences";
import { modifierKey } from "./CommandPalette";

export type Stash = { id: string; selector: string; message: string };
export type StashAction = "apply" | "pop" | "drop";
type Action = StashAction;
type Prompt = { kind: "create"; paths: string[] | null } | { kind: "drop"; stashes: Stash[] };
// Modifier clicks pick stashes for a bulk delete: Cmd/Ctrl toggles one, Shift extends the range from the last pick.
export type StashPick = { id: string; toggle: boolean; range: boolean };

export function StashList({
  stashes,
  busy,
  loading,
  error,
  onAction,
  onRefresh,
  showStashes = true,
  onToggleStashes,
  selected = null,
  onReveal,
  picked = [],
  onPick,
  onDeletePicked,
  onClearPicked,
}: {
  showStashes?: boolean;
  onToggleStashes?: () => void;
  selected?: string | null;
  onReveal?: (stash: Stash) => void;
  picked?: string[];
  onPick?: (pick: StashPick) => void;
  onDeletePicked?: (stash?: Stash) => void;
  onClearPicked?: () => void;
  stashes: Stash[];
  busy: boolean;
  loading: boolean;
  error: string;
  onAction: (stash: Stash, action: Action) => void;
  onRefresh: () => void;
}) {
  const { t, message } = useI18n();
  return (
    <LayoutDetails
      section="refs:stashes"
      defaultOpen={false}
      className={`reference-section stash-section${showStashes ? "" : " graph-refs-hidden"}`}
      onKeyDown={(event) => {
        const entry =
          event.target instanceof Element
            ? event.target.closest<HTMLDetailsElement>(".stash-entry")
            : null;
        if (!entry) return;
        // Delete on a stash row removes it, or every picked stash when it is one of them.
        if (
          (event.key === "Delete" || event.key === "Backspace") &&
          event.target instanceof HTMLElement &&
          event.target.matches("summary") &&
          onDeletePicked &&
          !busy &&
          !loading
        ) {
          event.preventDefault();
          event.stopPropagation();
          onDeletePicked(
            stashes.find((stash) => `stash:${stash.id}` === entry.dataset.layoutSection),
          );
          return;
        }
        if (!["Escape", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape" && picked.length && !entry.open) {
          onClearPicked?.();
          return;
        }
        if (event.key === "Escape") {
          entry.open = false;
          entry.querySelector<HTMLElement>("summary")?.focus();
          return;
        }
        entry.open = true;
        const buttons = Array.from(
          entry.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
        );
        const index = buttons.findIndex((button) => button === document.activeElement);
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? buttons.length - 1
              : nextItemIndex(index, buttons.length, event.key === "ArrowUp");
        buttons[next]?.focus();
      }}
    >
      <summary>
        <Icon name="chevron-down" size={12} />
        {t("sidebar.stashesHeading")} <span>{stashes.length}</span>
        {onToggleStashes && (
          <GraphVisibilityButton
            visible={showStashes}
            label={showStashes ? t("sidebar.hideAllStashes") : t("graph.showAllStashes")}
            onToggle={onToggleStashes}
          />
        )}
      </summary>
      {loading && <Skeleton rows={2} label={t("stash.loading")} />}
      {error ? (
        <div className="stash-list-error" role="alert">
          <p>{message(error)}</p>
          <button disabled={busy || loading} onClick={onRefresh}>
            {t("common.retry")}
          </button>
        </div>
      ) : (
        !loading && !stashes.length && <p className="sidebar-empty">{t("stash.empty")}</p>
      )}
      {picked.length > 0 && (
        <div
          className="stash-picked-bar"
          role="group"
          aria-label={t("stash.selectedCount", { count: picked.length })}
        >
          <span>{t("stash.selectedCount", { count: picked.length })}</span>
          <button
            className="stash-delete"
            disabled={busy || loading}
            onClick={() => onDeletePicked?.()}
            title={t("stash.deleteTitle", { count: picked.length })}
          >
            <Icon name="trash-2" size={13} />
            {t("common.delete")}
          </button>
          <button
            className="icon-button"
            aria-label={t("stash.clearSelection")}
            title={t("stash.clearSelection")}
            onClick={onClearPicked}
          >
            <Icon name="x" size={13} />
          </button>
        </div>
      )}
      {stashes.map((stash) => (
        <LayoutDetails
          section={`stash:${stash.id}`}
          defaultOpen={false}
          className={`stash-entry${selected === stash.id ? " stash-entry-selected" : ""}${picked.includes(stash.id) ? " stash-entry-picked" : ""}`}
          key={stash.id}
          onToggle={(event) => {
            // One stash open at a time: opening one closes the others.
            const entry = event.currentTarget;
            if (entry.open)
              entry.parentElement
                ?.querySelectorAll<HTMLDetailsElement>(":scope > .stash-entry[open]")
                .forEach((other) => {
                  if (other !== entry) other.open = false;
                });
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            event.currentTarget.open = true;
            const entry = event.currentTarget;
            requestAnimationFrame(() => entry.querySelector<HTMLButtonElement>("button")?.focus());
          }}
        >
          <summary
            title={`${stash.selector} · ${stash.message}${onPick ? `\n${t("stash.multiSelectHint", { modifier: modifierKey })}` : ""}`}
            onMouseDown={(event) => {
              if (onPick && event.shiftKey) event.preventDefault();
            }}
            onClick={(event) => {
              const toggle = event.metaKey || event.ctrlKey;
              if (onPick && (toggle || event.shiftKey)) {
                event.preventDefault();
                onPick({ id: stash.id, toggle, range: event.shiftKey });
                return;
              }
              if (picked.length) onClearPicked?.();
              onReveal?.(stash);
            }}
          >
            <Icon name="archive" size={14} />
            <span>{stash.message}</span>
            <Icon name="chevron-down" size={12} />
          </summary>
          <div
            className="stash-entry-actions"
            role="group"
            aria-label={t("stash.actionsFor", { name: stash.message })}
          >
            <small>
              {stash.selector} · {stash.id.slice(0, 7)}
            </small>
            <button
              disabled={busy || loading}
              onClick={() => onAction(stash, "apply")}
              title={t("stash.applyDescription")}
            >
              <Icon name="archive-restore" size={14} />
              {t("stash.apply")}
            </button>
            <button
              disabled={busy || loading}
              onClick={() => onAction(stash, "pop")}
              title={t("stash.popDescription")}
            >
              <Icon name="archive-restore" size={14} />
              {t("stash.pop")}
            </button>
            <button
              className="stash-delete"
              disabled={busy || loading}
              onClick={() => onAction(stash, "drop")}
            >
              <Icon name="x" size={14} />
              {t("stash.delete")}
            </button>
          </div>
        </LayoutDetails>
      ))}
    </LayoutDetails>
  );
}

export default function useStashes({
  commitMessage,
  repositoryPath,
  refreshRevision,
  changes,
  bare,
  showStashes,
  onToggleStashes,
  selected,
  onReveal,
  operation,
  busy,
  onBusyChange,
  onRefresh,
  onWorktree,
}: {
  showStashes: boolean;
  onToggleStashes: () => void;
  selected: string | null;
  onReveal: (stash: Stash) => void;
  commitMessage?: { current: string };
  repositoryPath: string;
  refreshRevision: number;
  changes: WorktreeChanges | null;
  bare: boolean;
  operation: { current: boolean };
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onRefresh: () => void;
  onWorktree: () => void;
}) {
  const { t, message } = useI18n();
  const stashId = useId();
  const [stashes, setStashes] = useState<Stash[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [summary, setSummary] = useState("");
  const [pending, setPending] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const pickAnchor = useRef<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuControl = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const menuByKeyboard = useRef(false);
  const returnFocus = useRef<HTMLElement | null>(null);
  const unavailable = busy || pending || loading;
  const canCreate =
    !unavailable &&
    !bare &&
    !!changes &&
    !changes.conflicts.length &&
    !!(changes.staged.length + changes.unstaged.length);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError("");
    invoke<Stash[]>("repository_stashes", { path: repositoryPath })
      .then((result) => {
        if (active) setStashes(result);
      })
      .catch((cause) => {
        if (active) setLoadError(String(cause));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [repositoryPath, refreshRevision]);
  // A stash that is gone (popped, dropped elsewhere) leaves the selection.
  useEffect(() => {
    setPicked((ids) => {
      const next = ids.filter((id) => stashes.some((stash) => stash.id === id));
      return next.length === ids.length ? ids : next;
    });
  }, [stashes]);
  useEffect(() => {
    setPicked([]);
    pickAnchor.current = null;
  }, [repositoryPath]);
  useEffect(() => {
    if (prompt) dialog.current?.showModal();
    else dialog.current?.close();
  }, [prompt]);
  useEffect(() => {
    if (notice) {
      showToast({ text: notice });
      setNotice("");
    }
  }, [notice]);
  useEffect(() => {
    if (error && !prompt) {
      showToast({ error: true, title: t("stash.error.failed"), text: error });
      setError("");
    }
  }, [error, prompt, t]);

  function close() {
    setPrompt(null);
    setError("");
    requestAnimationFrame(() => {
      if (returnFocus.current?.isConnected) returnFocus.current.focus();
    });
  }
  function open(next: Prompt) {
    if (operation.current) return;
    returnFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // A commit summary already typed becomes the stash message, still editable in the dialog.
    setSummary(next.kind === "create" ? (commitMessage?.current.trim() ?? "") : "");
    setError("");
    setNotice("");
    setPrompt(next);
  }
  function create(paths: string[] | null) {
    if (canCreate) open({ kind: "create", paths });
  }
  function pick({ id, toggle, range }: StashPick) {
    const ids = stashes.map((stash) => stash.id);
    const anchor =
      pickAnchor.current && ids.includes(pickAnchor.current)
        ? pickAnchor.current
        : selected && ids.includes(selected)
          ? selected
          : null;
    if (range && anchor) {
      const [from, to] = [ids.indexOf(anchor), ids.indexOf(id)].sort((a, b) => a - b);
      const span = ids.slice(from, to + 1);
      setPicked((current) => (toggle ? [...new Set([...current, ...span])] : span));
      return;
    }
    pickAnchor.current = id;
    setPicked((current) => {
      // The first modifier click also keeps the stash already shown, as a plain click picked it.
      const base =
        !current.length && selected && selected !== id && ids.includes(selected)
          ? [selected]
          : current;
      return base.includes(id) ? base.filter((entry) => entry !== id) : [...base, id];
    });
  }
  function clearPicked() {
    setPicked([]);
    pickAnchor.current = null;
  }
  function dropPicked(stash?: Stash) {
    if (unavailable || operation.current) return;
    const targets =
      stash && !picked.includes(stash.id)
        ? [stash]
        : stashes.filter((item) => picked.includes(item.id));
    if (targets.length) open({ kind: "drop", stashes: targets });
  }
  // Drops one stash at a time, by id, so the list shifting under stash@{n} can't hit the wrong one; a failure keeps the rest in the dialog.
  async function dropAll(targets: Stash[]) {
    if (operation.current) return;
    operation.current = true;
    onBusyChange(true);
    setPending(true);
    setError("");
    setNotice("");
    const dropped: string[] = [];
    try {
      for (const stash of targets) {
        await invoke("repository_stash_action", {
          path: repositoryPath,
          id: stash.id,
          action: "drop",
        });
        dropped.push(stash.id);
      }
      setNotice(t("stash.deletedCount", { count: targets.length }));
      setPicked((ids) => ids.filter((id) => !dropped.includes(id)));
      close();
    } catch (cause) {
      setError(String(cause));
      if (dropped.length)
        setPrompt({
          kind: "drop",
          stashes: targets.filter((stash) => !dropped.includes(stash.id)),
        });
    } finally {
      operation.current = false;
      onBusyChange(false);
      setPending(false);
      onRefresh();
    }
  }
  async function run(action: "create" | Action, stash?: Stash) {
    if (operation.current) return;
    operation.current = true;
    onBusyChange(true);
    setPending(true);
    setError("");
    setNotice("");
    try {
      if (action === "create") {
        if (prompt?.kind !== "create") return;
        await invoke("repository_stash_create", {
          path: repositoryPath,
          message: summary.trim(),
          paths: prompt.paths,
        });
        setNotice(t("stash.created"));
      } else {
        const result = await invoke<{ conflicts: boolean }>("repository_stash_action", {
          path: repositoryPath,
          id: stash!.id,
          action,
        });
        setNotice(
          result.conflicts
            ? t(action === "pop" ? "stash.popConflicts" : "stash.conflictsKept")
            : action === "drop"
              ? t("stash.deleted")
              : action === "pop"
                ? t("stash.popped")
                : t("stash.applied"),
        );
      }
      close();
    } catch (cause) {
      setError(String(cause));
    } finally {
      operation.current = false;
      onBusyChange(false);
      setPending(false);
      if (action !== "drop") onWorktree();
      onRefresh();
    }
  }
  function act(stash: Stash, action: Action) {
    if (unavailable || operation.current) return;
    if (action === "drop") open({ kind: "drop", stashes: [stash] });
    else void run(action, stash);
  }
  const latestDisabled = unavailable || bare || !stashes.length || !!loadError;
  // Apply keeps the stash, Pop removes it: both act on the latest stash.
  // Same in-app popover as the Pull mode menu, so the toolbar menus look and behave alike.
  useEffect(() => {
    if (!menuOpen) return;
    if (menuByKeyboard.current)
      menuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    else menuRef.current?.focus();
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuControl.current?.contains(event.target))
        setMenuOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [menuOpen]);
  useEffect(() => {
    if (latestDisabled) setMenuOpen(false);
  }, [latestDisabled]);
  function pickLatest(action: "apply" | "pop") {
    setMenuOpen(false);
    act(stashes[0], action);
  }
  return {
    stashes,
    canCreate,
    canPop: !latestDisabled,
    create,
    applyLatest: () => {
      if (!latestDisabled) act(stashes[0], "apply");
    },
    popLatest: () => {
      if (!latestDisabled) act(stashes[0], "pop");
    },
    stashDisabled: unavailable || bare,
    actOn: (id: string, action: StashAction) => {
      const stash = stashes.find((item) => item.id === id);
      if (stash) act(stash, action);
    },
    toolbar: (
      <div className="stash-toolbar">
        <button
          className="stash-trigger"
          aria-label={t("stash.saveAll")}
          disabled={!canCreate}
          onClick={() => create(null)}
          title={t("stash.saveAll")}
        >
          <Icon name="archive" />
          <span className="control-label">Stash</span>
        </button>
        <div ref={menuControl} className="stash-pop-control">
          <button
            type="button"
            ref={menuTrigger}
            className="icon-button stash-options"
            aria-label={t("stash.moreActions")}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-controls={`${stashId}-menu`}
            title={
              latestDisabled && !stashes.length ? t("stash.empty") : t("stash.applyOrPopLatest")
            }
            disabled={latestDisabled}
            onClick={(event) => {
              menuByKeyboard.current = event.detail === 0;
              setMenuOpen((value) => !value);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                event.stopPropagation();
                menuByKeyboard.current = true;
                setMenuOpen(true);
              }
            }}
          >
            <Icon name="chevron-down" size={12} />
          </button>
          {menuOpen && stashes[0] && (
            <div
              ref={menuRef}
              className="pull-menu stash-menu"
              id={`${stashId}-menu`}
              role="menu"
              tabIndex={-1}
              aria-label={t("stash.latest")}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Escape" || event.key === "Tab") {
                  setMenuOpen(false);
                  if (event.key === "Escape") {
                    event.preventDefault();
                    menuTrigger.current?.focus();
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
              <p title={`${stashes[0].selector} · ${stashes[0].message}`}>
                {t("stash.latest")}: {stashes[0].message}
              </p>
              <button role="menuitem" disabled={latestDisabled} onClick={() => pickLatest("apply")}>
                <Icon name="archive-restore" size={14} />
                <span>{t("stash.apply")}</span>
                <small>{t("stash.keepsLower")}</small>
              </button>
              <button role="menuitem" disabled={latestDisabled} onClick={() => pickLatest("pop")}>
                <Icon name="archive-restore" size={14} />
                <span>{t("stash.pop")}</span>
                <small>{t("stash.removesLower")}</small>
              </button>
            </div>
          )}
        </div>
      </div>
    ),
    sidebar: (
      <StashList
        showStashes={showStashes}
        onToggleStashes={onToggleStashes}
        selected={selected}
        onReveal={onReveal}
        stashes={stashes}
        busy={busy || pending}
        loading={loading}
        error={loadError}
        onAction={act}
        onRefresh={onRefresh}
        picked={picked}
        onPick={pick}
        onDeletePicked={dropPicked}
        onClearPicked={clearPicked}
      />
    ),
    dialogs: (
      <>
        <dialog
          ref={dialog}
          className="stash-dialog"
          aria-labelledby={`${stashId}-title`}
          onCancel={(event) => {
            event.preventDefault();
            if (!pending) close();
          }}
        >
          {prompt && (
            <form
              aria-busy={pending}
              onSubmit={(event) => {
                event.preventDefault();
                if (prompt.kind === "create") void run("create");
                else void dropAll(prompt.stashes);
              }}
            >
              <header>
                <h2 id={`${stashId}-title`}>
                  <Icon name="archive" />
                  {prompt.kind === "create"
                    ? t("stash.create")
                    : t("stash.deleteTitle", { count: prompt.stashes.length })}
                </h2>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t("common.close")}
                  title={t("common.close")}
                  disabled={pending}
                  onClick={close}
                >
                  <Icon name="x" />
                </button>
              </header>
              {prompt.kind === "create" ? (
                <>
                  <p>
                    {prompt.paths
                      ? t("stash.saveSelectedDescription", { count: prompt.paths.length })
                      : t("stash.saveAllDescription")}
                  </p>
                  {prompt.paths && (
                    <ul className="stash-paths">
                      {prompt.paths.map((path) => (
                        <li key={path}>{path}</li>
                      ))}
                    </ul>
                  )}
                  <label htmlFor={`${stashId}-message`}>{t("stash.messagePlaceholder")}</label>
                  <input
                    autoFocus
                    id={`${stashId}-message`}
                    value={summary}
                    disabled={pending}
                    onChange={(event) => setSummary(event.target.value)}
                    placeholder={t("stash.wipOnCurrentBranch")}
                  />
                </>
              ) : (
                <>
                  <p>{t("stash.deleteConfirm", { count: prompt.stashes.length })}</p>
                  <div className="stash-drop-list">
                    {prompt.stashes.map((stash) => (
                      <blockquote key={stash.id}>
                        {stash.message}
                        <small>
                          {stash.selector} · {stash.id.slice(0, 7)}
                        </small>
                      </blockquote>
                    ))}
                  </div>
                </>
              )}
              {error && (
                <div className="stash-dialog-error" role="alert">
                  {message(error)}
                </div>
              )}
              <footer>
                <button type="button" disabled={pending} onClick={close}>
                  {t("common.cancel")}
                </button>
                <button
                  className={prompt.kind === "drop" ? "stash-danger" : "primary"}
                  disabled={pending}
                  type="submit"
                >
                  {pending
                    ? t("operation.inProgress")
                    : prompt.kind === "drop"
                      ? prompt.stashes.length > 1
                        ? t("stash.deleteTitle", { count: prompt.stashes.length })
                        : t("stash.delete")
                      : t("stash.create")}
                </button>
              </footer>
            </form>
          )}
        </dialog>
      </>
    ),
  };
}
