import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { gitPreferences } from "./gitPreferences";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { showToast } from "./Toasts";
import { branchColorIndex } from "./graph";
import { modifierKey } from "./CommandPalette";
import { activeGroup, isGrouped, type RepoGroup, type RepoGroups } from "./repoGroups";
import type { RepositoryTab } from "./repositorySession";
import type { PullInfo } from "./PullButton";
import "./RepositoryDialogs.css";
import "./RepoGroupViews.css";

export type GroupStatus = {
  path: string;
  branch: string | null;
  upstream: boolean;
  ahead: number;
  behind: number;
  changes: number;
  conflicts: number;
  lastCommitAt?: number | null;
  lastPushAt?: number | null;
  error: string | null;
};
const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
const ctrl = (index: number) => `${modifierKey === "⌘" ? "⌃" : "Ctrl+"}${index + 1}`;
const nameOf = (path: string, tabs: RepositoryTab[]) =>
  tabs.find((tab) => tab.repository.path === path)?.repository.name ?? baseName(path);

/** Reads branch, ahead/behind and local changes of many repositories in one call; reloads when `revision` changes. */
export function useGroupStatus(paths: string[], revision: number, enabled = true) {
  const [statuses, setStatuses] = useState<Map<string, GroupStatus>>(new Map());
  const key = paths.join("\n");
  useEffect(() => {
    if (!enabled || !key) return;
    let current = true;
    invoke<GroupStatus[]>("repository_group_status", { paths: key.split("\n") })
      .then((result) => {
        if (current) setStatuses(new Map(result.map((status) => [status.path, status])));
      })
      .catch(() => {
        /* Rows keep the last known state; each repository still opens normally. */
      });
    return () => {
      current = false;
    };
  }, [key, revision, enabled]);
  return statuses;
}

function groupSummary(group: RepoGroup, statuses: Map<string, GroupStatus>) {
  const known = group.paths
    .map((path) => statuses.get(path))
    .filter((status): status is GroupStatus => !!status);
  return {
    dirty: known.filter((status) => status.changes > 0).length,
    behind: known.reduce((sum, status) => sum + status.behind, 0),
  };
}

/** Moves focus between menu items with arrows, Home and End, like the toolbar dropdowns. */
function menuKeys(event: KeyboardEvent<HTMLElement>, close: () => void) {
  const items = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'),
  ];
  const index = items.indexOf(document.activeElement as HTMLButtonElement);
  const next =
    event.key === "ArrowDown"
      ? (index + 1) % items.length
      : event.key === "ArrowUp"
        ? (index - 1 + items.length) % items.length
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? items.length - 1
            : null;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    close();
    return;
  }
  if (next === null || !items.length) return;
  event.preventDefault();
  items[next].focus();
}

export function GroupSwitcher({
  state,
  tabs,
  busy,
  onSwitch,
  onSelectTab,
  onNew,
  onEdit,
}: {
  state: RepoGroups;
  tabs: RepositoryTab[];
  busy: boolean;
  onSwitch: (id: string | null) => void;
  onSelectTab: (path: string) => void;
  onNew: () => void;
  onEdit: (group: RepoGroup) => void;
}) {
  const { t } = useI18n();
  const menuId = useId();
  const control = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const openedByKeyboard = useRef(false);
  const group = activeGroup(state);
  const ungrouped = tabs.filter((tab) => !isGrouped(state, tab.repository.path));
  const statuses = useGroupStatus(
    [...new Set(state.groups.flatMap((entry) => entry.paths))],
    open ? 1 : 0,
    open,
  );
  useEffect(() => {
    if (!open) return;
    if (openedByKeyboard.current)
      menu.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus();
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
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const pick = (run: () => void) => {
    setOpen(false);
    run();
  };
  const label = group ? t("groups.named", { name: group.name }) : t("groups.repositoryGroups");
  return (
    <div ref={control} className="group-switch-control">
      <button
        ref={trigger}
        className={`group-switch${group ? "" : " is-empty"}`}
        disabled={busy}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={label}
        title={label}
        onKeyDown={(event) => {
          if (["ArrowDown", "Enter", " "].includes(event.key)) openedByKeyboard.current = true;
        }}
        onPointerDown={() => {
          openedByKeyboard.current = false;
        }}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="group-switch-glyph">
          <Icon name="layers" size={12} />
        </span>
        {group && (
          <>
            <span className="group-switch-name">{group.name}</span>
            <span className="group-switch-count">{group.paths.length}</span>
          </>
        )}
        <Icon name="chevron-down" size={12} />
      </button>
      {open && (
        <div
          ref={menu}
          id={menuId}
          className="pull-menu group-menu"
          role="menu"
          tabIndex={-1}
          aria-label={t("groups.repositoryGroups")}
          onKeyDown={(event) => menuKeys(event, close)}
        >
          <p>{state.groups.length ? t("groups.switchHint") : t("groups.emptyHint")}</p>
          {state.groups.map((entry, index) => {
            const summary = groupSummary(entry, statuses);
            return (
              <button
                key={entry.id}
                role="menuitem"
                className={`group-menu-item${entry.id === state.activeId ? " is-active" : ""}`}
                aria-current={entry.id === state.activeId || undefined}
                onClick={() => pick(() => onSwitch(entry.id))}
              >
                <span className="group-menu-glyph">
                  <Icon name="layers" size={14} />
                </span>
                <span className="group-menu-text">
                  <strong>{entry.name}</strong>
                  <small>{entry.paths.map((path) => nameOf(path, tabs)).join(", ")}</small>
                </span>
                <span className="group-menu-meta">
                  {summary.behind > 0 && <span className="group-behind">↓{summary.behind}</span>}
                  {summary.dirty > 0 && (
                    <span className="group-dirty">
                      {t("groups.withChangesCount", { count: summary.dirty })}
                    </span>
                  )}
                  {index < 9 && <kbd>{ctrl(index)}</kbd>}
                </span>
              </button>
            );
          })}
          {ungrouped.length > 0 && (
            <>
              <hr />
              <button
                role="menuitem"
                className={`group-menu-heading${state.activeId === null ? " is-active" : ""}`}
                onClick={() => pick(() => onSwitch(null))}
              >
                <span>{t("groups.ungrouped")}</span>
                {state.groups.length < 9 && <kbd>{ctrl(state.groups.length)}</kbd>}
              </button>
              {ungrouped.map((tab) => (
                <button
                  key={tab.repository.path}
                  role="menuitem"
                  title={tab.repository.path}
                  onClick={() => pick(() => onSelectTab(tab.repository.path))}
                >
                  <Icon name="folder-git-2" size={14} />
                  <span>{tab.repository.name}</span>
                  {tab.repository.branch && (
                    <small className="group-branch">{tab.repository.branch}</small>
                  )}
                </button>
              ))}
            </>
          )}
          <hr />
          <button role="menuitem" onClick={() => pick(onNew)}>
            <Icon name="plus" size={14} />
            <span>{t("groups.newMenu")}</span>
          </button>
          <button
            role="menuitem"
            disabled={!group}
            title={group ? undefined : t("groups.noActiveGroup")}
            onClick={() => group && pick(() => onEdit(group))}
          >
            <Icon name="square-pen" size={14} />
            <span>{t("groups.editMenu")}</span>
          </button>
        </div>
      )}
    </div>
  );
}

export function GroupPanel({
  state,
  tabs,
  activePath,
  busyPaths,
  revision,
  onSelect,
  onSwitch,
  onNew,
  onEdit,
  onDelete,
  onOperation,
  onRefreshPath,
}: {
  state: RepoGroups;
  tabs: RepositoryTab[];
  activePath: string | null;
  busyPaths: Set<string>;
  revision: number;
  onSelect: (path: string) => void;
  onSwitch: (id: string | null) => void;
  onNew: () => void;
  onEdit: (group: RepoGroup) => void;
  onDelete: (group: RepoGroup) => void;
  onOperation: (path: string, busy: boolean) => void;
  onRefreshPath: (path: string) => void;
}) {
  const { t, message } = useI18n();
  const group = activeGroup(state);
  const [pending, setPending] = useState<"fetch" | "pull" | null>(null);
  const [localRevision, setLocalRevision] = useState(0);
  const statuses = useGroupStatus(group?.paths ?? [], revision + localRevision, !!group);
  const open = new Set(tabs.map((tab) => tab.repository.path));
  const others = state.groups.filter((entry) => entry.id !== state.activeId);
  const hasUngrouped = tabs.some((tab) => !isGrouped(state, tab.repository.path));
  const pullable =
    group?.paths.filter((path) => {
      const status = statuses.get(path);
      return (
        status &&
        !status.error &&
        status.upstream &&
        status.behind > 0 &&
        !status.conflicts &&
        !busyPaths.has(path)
      );
    }) ?? [];
  const behind = pullable.reduce((sum, path) => sum + (statuses.get(path)?.behind ?? 0), 0);

  async function runAll(kind: "fetch" | "pull", paths: string[]) {
    if (pending || !group) return;
    setPending(kind);
    paths.forEach((path) => onOperation(path, true));
    const results = await Promise.allSettled(
      paths.map(async (path) => {
        if (kind === "fetch") {
          await invoke("repository_fetch", {
            path,
            remote: null,
            prune: gitPreferences().autoPrune,
          });
          return;
        }
        const info = await invoke<PullInfo>("repository_pull_info", { path });
        const result = await invoke<{ status: string; message: string }>("repository_pull", {
          path,
          branch: info.branch,
          remote: info.upstreamRemote,
          targetBranch: info.upstreamBranch,
          mode: "ff-only",
        });
        if (result.status !== "completed") throw new Error(result.message);
      }),
    );
    paths.forEach((path) => {
      onOperation(path, false);
      if (open.has(path)) onRefreshPath(path);
    });
    const failed = results.flatMap((result, index) =>
      result.status === "rejected" ? [{ path: paths[index], error: String(result.reason) }] : [],
    );
    const done = paths.length - failed.length;
    if (done)
      showToast({
        text:
          kind === "fetch"
            ? t("groups.fetchCompleted", { count: done })
            : t("groups.pullCompleted", { count: done }),
      });
    for (const failure of failed)
      showToast({
        error: true,
        title: t(kind === "fetch" ? "groups.fetchFailedIn" : "groups.pullFailedIn", {
          name: nameOf(failure.path, tabs),
        }),
        text: message(failure.error.replace(/^Error: /, "")),
      });
    setLocalRevision((value) => value + 1);
    setPending(null);
  }

  const groupLinks = (
    <>
      {(others.length > 0 || (group && hasUngrouped)) && (
        <div className="sidebar-section-title">
          {t(group ? "groups.otherGroupsHeading" : "groups.groupsHeading")}
        </div>
      )}
      {others.map((entry) => (
        <button key={entry.id} className="sidebar-row" onClick={() => onSwitch(entry.id)}>
          <Icon name="layers" />
          <span>{entry.name}</span>
          <span className="sidebar-count">{entry.paths.length}</span>
        </button>
      ))}
      {group && hasUngrouped && (
        <button className="sidebar-row" onClick={() => onSwitch(null)}>
          <Icon name="folder-git-2" />
          <span>{t("groups.ungrouped")}</span>
        </button>
      )}
      <button className="sidebar-row group-new" onClick={onNew}>
        <Icon name="plus" />
        <span>{t("groups.newMenu")}</span>
      </button>
    </>
  );
  if (!group)
    return (
      <div className="sidebar-scroll group-panel">
        <div className="sidebar-heading">{t("groups.group")}</div>
        <p className="sidebar-empty group-empty">{t("groups.ungroupedHint")}</p>
        {groupLinks}
      </div>
    );
  return (
    <div className="sidebar-scroll group-panel" aria-busy={!!pending}>
      <div className="sidebar-heading">
        <span className="group-heading">
          {t("groups.group")} <strong title={group.name}>{group.name}</strong>
        </span>
        <div className="sidebar-heading-actions">
          <button
            className="icon-button"
            onClick={() => onEdit(group)}
            title={t("groups.editMenu")}
            aria-label={t("groups.editMenu")}
          >
            <Icon name="square-pen" size={14} />
          </button>
          <button
            className="icon-button"
            onClick={() => onDelete(group)}
            title={t("groups.delete")}
            aria-label={t("groups.delete")}
          >
            <Icon name="trash-2" size={14} />
          </button>
        </div>
      </div>
      <div className="group-actions">
        <button
          disabled={!!pending}
          title={t("groups.fetchAllDescription")}
          onClick={() =>
            void runAll(
              "fetch",
              group.paths.filter((path) => !busyPaths.has(path)),
            )
          }
        >
          <Icon name="refresh-cw" size={14} />
          {pending === "fetch" ? t("groups.fetching") : t("fetch.title")}
        </button>
        <button
          disabled={!!pending || !pullable.length}
          title={pullable.length ? t("groups.pullDescription") : t("groups.noneBehind")}
          onClick={() => void runAll("pull", pullable)}
        >
          <Icon name="arrow-down-to-line" size={14} />
          {pending === "pull" ? t("pull.pendingLabel") : t("pull.title")}
          {behind > 0 && <span className="group-behind">{behind}</span>}
        </button>
      </div>
      <ul className="group-repos" aria-label={t("groups.repositoriesInGroup")}>
        {group.paths.map((path) => {
          const status = statuses.get(path);
          const branch =
            status?.branch ??
            tabs.find((tab) => tab.repository.path === path)?.repository.branch ??
            null;
          const sync = !status
            ? ""
            : status.error
              ? null
              : !status.upstream
                ? t("groups.noUpstreamLower")
                : !status.ahead && !status.behind
                  ? t("groups.upToDateLower")
                  : null;
          return (
            <li key={path}>
              <button
                className={`group-repo${path === activePath ? " sidebar-selected" : ""}${open.has(path) ? "" : " is-closed"}`}
                aria-current={path === activePath || undefined}
                title={path}
                onClick={() => onSelect(path)}
              >
                <span className="group-repo-name">
                  <Icon name="folder-git-2" size={14} />
                  <span>{nameOf(path, tabs)}</span>
                </span>
                <span
                  className="group-repo-branch"
                  style={
                    {
                      "--lane": branch
                        ? `var(--lane-${branchColorIndex(branch)})`
                        : "var(--lane-muted)",
                    } as CSSProperties
                  }
                >
                  {status?.error ? (
                    <span className="group-error">{t("groups.unavailableLower")}</span>
                  ) : (
                    <>
                      <Icon name="git-branch" size={12} />
                      <span>{branch ?? t("branch.detachedHead")}</span>
                    </>
                  )}
                </span>
                <span className="group-repo-sync">
                  {status && !status.error && (
                    <>
                      {status.ahead > 0 && (
                        <span
                          className="group-ahead"
                          title={t("push.commitsToPush", { count: status.ahead })}
                        >
                          ↑{status.ahead}
                        </span>
                      )}
                      {status.behind > 0 && (
                        <span
                          className="group-behind"
                          title={t("pull.commitsToPull", { count: status.behind })}
                        >
                          ↓{status.behind}
                        </span>
                      )}
                      {sync}
                    </>
                  )}
                </span>
                <span className="group-repo-changes">
                  {!open.has(path) ? (
                    t("groups.closedLower")
                  ) : status && !status.error ? (
                    status.conflicts ? (
                      <span className="group-conflicts">
                        {t("groups.conflictsCount", { count: status.conflicts })}
                      </span>
                    ) : status.changes ? (
                      <span className="group-dirty">
                        {t("groups.changesCount", { count: status.changes })}
                      </span>
                    ) : (
                      t("groups.cleanLower")
                    )
                  ) : null}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {groupLinks}
    </div>
  );
}

type Candidate = { path: string; name: string };
export function GroupDialog({
  group,
  tabs,
  onSave,
  onClose,
}: {
  group: RepoGroup | null;
  tabs: RepositoryTab[];
  onSave: (value: { id?: string; name: string; paths: string[] }) => void;
  onClose: () => void;
}) {
  const { t, message } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const tabCandidates: Candidate[] = [
    ...(group?.paths ?? []),
    ...tabs.map((tab) => tab.repository.path),
  ]
    .filter((path, index, all) => all.indexOf(path) === index)
    .map((path) => ({ path, name: nameOf(path, tabs) }));
  const [mode, setMode] = useState<"tabs" | "folder">("tabs");
  const [name, setName] = useState(group?.name ?? "");
  const [folder, setFolder] = useState<{ path: string; repositories: Candidate[] } | null>(null);
  const [checked, setChecked] = useState<Set<string>>(
    () => new Set(group?.paths ?? tabs.map((tab) => tab.repository.path)),
  );
  const [error, setError] = useState("");
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement as HTMLElement | null;
    element.showModal();
    element.querySelector<HTMLInputElement>("input")?.focus();
    return () => {
      element.close();
      previous?.focus();
    };
  }, []);
  const candidates = mode === "tabs" ? tabCandidates : (folder?.repositories ?? []);
  const selected = candidates
    .filter((candidate) => checked.has(candidate.path))
    .map((candidate) => candidate.path);
  async function chooseFolder() {
    setError("");
    setSearching(true);
    try {
      const path = await invoke<string | null>("select_clone_directory", {
        defaultPath: folder?.path ?? null,
      });
      if (!path) return;
      const repositories = await invoke<Candidate[]>("find_repositories", { folder: path });
      setFolder({ path, repositories });
      setChecked(new Set(repositories.map((repository) => repository.path)));
      if (!name.trim()) setName(baseName(path));
      if (!repositories.length) setError(t("groups.noRepositoryInFolder"));
    } catch (cause) {
      setError(String(cause));
    } finally {
      setSearching(false);
    }
  }
  const switchMode = (next: "tabs" | "folder") => {
    setMode(next);
    setError("");
    if (next === "tabs")
      setChecked(new Set(group?.paths ?? tabs.map((tab) => tab.repository.path)));
    else if (folder) setChecked(new Set(folder.repositories.map((repository) => repository.path)));
  };
  return (
    <dialog
      ref={dialog}
      className="git-dialog group-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!name.trim() || !selected.length) return;
          onSave({ id: group?.id, name, paths: selected });
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name="layers" size={14} />
          </span>
          <div>
            <h2 id={titleId}>{group ? t("groups.edit") : t("groups.new")}</h2>
            <p>
              {mode === "folder" && folder ? (
                <>
                  {t("branch.from")} <code>{folder.path}</code> ·{" "}
                  {t("groups.repositoriesFound", { count: folder.repositories.length })}
                </>
              ) : (
                t("groups.openTogetherHint")
              )}
            </p>
          </div>
        </header>
        <fieldset disabled={searching}>
          <div className="dialog-segments" role="group" aria-label={t("groups.source")}>
            <button type="button" aria-pressed={mode === "tabs"} onClick={() => switchMode("tabs")}>
              {t("groups.fromOpenTabs")}
            </button>
            <button
              type="button"
              aria-pressed={mode === "folder"}
              onClick={() => switchMode("folder")}
            >
              {t("groups.fromFolder")}
            </button>
          </div>
          <label className="dialog-field">
            {t("common.name")}
            <input
              required
              value={name}
              onChange={(event) => setName(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              placeholder={t("groups.namePlaceholder")}
            />
          </label>
          {mode === "folder" && (
            <button type="button" className="group-folder" onClick={() => void chooseFolder()}>
              <Icon name="folder-open" size={14} />
              <span>{folder ? folder.path : t("groups.chooseFolder")}</span>
              {searching && <small>{t("graph.search.searching")}</small>}
            </button>
          )}
          {candidates.length > 0 && (
            <div className="ref-picker">
              <span className="ref-picker-label">{t("common.repository")}</span>
              <ul className="group-candidates">
                {candidates.map((candidate) => (
                  <li key={candidate.path}>
                    <label title={candidate.path}>
                      <input
                        type="checkbox"
                        checked={checked.has(candidate.path)}
                        onChange={(event) =>
                          setChecked((current) => {
                            const next = new Set(current);
                            if (event.target.checked) next.add(candidate.path);
                            else next.delete(candidate.path);
                            return next;
                          })
                        }
                      />
                      <Icon name="folder-git-2" size={14} />
                      <span className="ref-name">{candidate.name}</span>
                      <small>{candidate.path}</small>
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {mode === "tabs" && !candidates.length && (
            <p className="dialog-note">
              <Icon name="info" size={14} />
              {t("groups.noTabsOpenHint")}
            </p>
          )}
          <p className="dialog-note">
            <Icon name="info" size={14} />
            {t("groups.rememberOnlyHint")}
          </p>
          {error && (
            <p className="dialog-note is-warning" role="alert">
              <Icon name="info" size={14} />
              {message(error)}
            </p>
          )}
        </fieldset>
        <footer>
          <span className="dialog-hint">
            <kbd>↵</kbd> {group ? t("conflicts.saveLower") : t("groups.createLower")}
          </span>
          <button type="button" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="submit" className="primary" disabled={!name.trim() || !selected.length}>
            {group ? t("groups.save") : t("groups.create")}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
