import CopyButton from "./CopyButton";
import AccountAvatar from "./AccountAvatar";
import { useI18n } from "./i18n";
import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { buildFileTree, type ChangedFile, type WorktreeChanges } from "./worktree";
import { FileViewControls, useFileView } from "./FileViewPreferences";
import { FolderRows, RenamedFrom, StatusIcon } from "./WorktreePanel";
import { Icon } from "./WorkspaceControls";
import { ignoresShortcuts, nextItemIndex } from "./keyboard";
import { showToast } from "./Toasts";
import { splitCoAuthors } from "./commitAvatars";
import { openInExternalEditor, openWithDefaultApp } from "./externalTools";
import "./CommitDetailsPanel.css";

export type CommitDetails = {
  id: string;
  parents: string[];
  subject: string;
  message: string;
  author: string;
  authorEmail: string;
  timestamp: number;
  committer: string;
  committerEmail: string;
  committerTimestamp: number;
  files: ChangedFile[];
};
const statuses: Record<string, string> = {
  added: "fileStatus.added",
  modified: "fileStatus.modified",
  deleted: "fileStatus.deleted",
  renamed: "fileStatus.renamed",
  copied: "fileStatus.copied",
  typechanged: "fileStatus.typeChanged",
};

export function CommitDetailsContent({
  details,
  selectedPath,
  onFile,
  githubRepository,
  onRestore,
  onFileHistory,
  restoreDisabled = false,
  onRemoveFromStash,
  repositoryPath,
}: {
  details: CommitDetails;
  selectedPath: string | null;
  onFile: (path: string) => void;
  githubRepository?: string | null;
  onRestore?: (file: ChangedFile) => void;
  onFileHistory?: (path: string, view: "history" | "blame") => void;
  restoreDisabled?: boolean;
  onRemoveFromStash?: (
    file: ChangedFile,
  ) => void /** Offers opening the working copy of a file in other apps. */;
  repositoryPath?: string;
}) {
  const fileMenu = !!(onRestore || onFileHistory || onRemoveFromStash || repositoryPath);
  const { t, locale } = useI18n();
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    file: ChangedFile;
    trigger: HTMLButtonElement;
  } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const close = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenu(null);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [menu]);
  const { tree, descending } = useFileView();
  const collator = new Intl.Collator(locale, { sensitivity: "base", numeric: true });
  const selectedRow = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const row = selectedRow.current;
    if (!row) return;
    for (
      let folder = row.closest("details");
      folder;
      folder = folder.parentElement?.closest("details") ?? null
    )
      folder.open = true;
    row.scrollIntoView({ block: "nearest" });
  }, [selectedPath, tree, descending]);
  const renderFile = (file: ChangedFile) => (
    <li className="file-row" key={file.path}>
      <button
        ref={selectedPath === file.path ? selectedRow : null}
        className={`changed-file ${selectedPath === file.path ? "file-selected" : ""}`}
        data-file-path={file.path}
        data-file-group="commit"
        aria-pressed={selectedPath === file.path}
        onClick={() => onFile(file.path)}
        onContextMenu={
          fileMenu
            ? (event) => {
                event.preventDefault();
                onFile(file.path);
                setMenu({
                  x: Math.max(8, Math.min(event.clientX, window.innerWidth - 240)),
                  y: Math.max(8, Math.min(event.clientY, window.innerHeight - 150)),
                  file,
                  trigger: event.currentTarget,
                });
              }
            : undefined
        }
        aria-label={`${t(statuses[file.status] ?? file.status)}: ${file.path}${file.originalPath ? t("commitDetails.renamedFrom", { path: file.originalPath }) : ""}`}
        title={`${file.originalPath ? `${file.originalPath} → ` : ""}${file.path} · ${t(statuses[file.status] ?? file.status)}`}
      >
        <StatusIcon status={file.status} />
        <span className="file-path">
          <RenamedFrom file={file} />
          <span className="file-name">{file.path.slice(file.path.lastIndexOf("/") + 1)}</span>
          {!tree && file.path.includes("/") && (
            <span className="file-directory">{file.path.slice(0, file.path.lastIndexOf("/"))}</span>
          )}
        </span>
      </button>
    </li>
  );
  const fullDate = new Intl.DateTimeFormat(locale, { dateStyle: "long", timeStyle: "short" });
  const { coAuthors, description } = splitCoAuthors(
    details.message.split("\n").slice(1).join("\n"),
    details.authorEmail,
  );
  return (
    <>
      <div className="commit-metadata">
        <div className="commit-people">
          <div className="commit-identity">
            <AccountAvatar
              name={details.author}
              email={details.authorEmail}
              github={!!githubRepository}
              size={28}
            />
            <div>
              <strong>{details.author || t("commit.unknownAuthor")}</strong>
              <span>{details.authorEmail}</span>
              <time dateTime={new Date(details.timestamp * 1000).toISOString()}>
                {fullDate.format(new Date(details.timestamp * 1000))}
              </time>
            </div>
          </div>
          {coAuthors.length > 0 && (
            <ul className="commit-coauthors" aria-label={t("commit.coAuthors")}>
              {coAuthors.map((person) => (
                <li key={person.email} title={`${person.name} <${person.email}>`}>
                  <AccountAvatar
                    name={person.name}
                    email={person.email}
                    github={!!githubRepository}
                    size={20}
                  />
                  <div>
                    <strong>{person.name}</strong>
                    <span>{person.email}</span>
                  </div>
                  <em>{t("commit.coAuthor")}</em>
                </li>
              ))}
            </ul>
          )}
        </div>
        <h3 className="commit-details-subject">{details.subject || t("commit.noMessage")}</h3>
        {description && <pre className="commit-full-message">{description}</pre>}
        <dl className="commit-ids">
          <div>
            <dt>{details.parents.length > 1 ? t("commit.parents") : t("commit.parent")}</dt>
            <dd>
              {details.parents.length
                ? details.parents.map((id) => (
                    <CopyButton key={id} value={id} label={t("commit.copySha")}>
                      <code title={id}>{id.slice(0, 7)}</code>
                      <Icon name="copy" size={12} />
                    </CopyButton>
                  ))
                : t("commit.initial")}
            </dd>
          </div>
        </dl>
        {details.parents.length > 1 && (
          <p className="commit-comparison">{t("commitDetails.mergeComparedWithFirstParent")}</p>
        )}
      </div>
      <div className="commit-files-heading file-list-toolbar">
        <h3 className="file-list-title">
          {t("commitDetails.filesChanged")}
          <span className="file-count">{details.files.length}</span>
        </h3>
        <FileViewControls />
      </div>
      <div
        className="commit-files-scroll"
        role="region"
        aria-label={t("commitDetails.filesChangedLabel")}
        tabIndex={0}
        onKeyDown={(event) => {
          if (ignoresShortcuts(event.target) || event.altKey) return;
          if (
            fileMenu &&
            (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
          ) {
            const row =
              event.target instanceof Element
                ? event.target.closest<HTMLButtonElement>(".changed-file")
                : null;
            if (row) {
              event.preventDefault();
              const bounds = row.getBoundingClientRect();
              row.dispatchEvent(
                new MouseEvent("contextmenu", {
                  bubbles: true,
                  cancelable: true,
                  clientX: bounds.left,
                  clientY: bounds.bottom,
                }),
              );
            }
            return;
          }
          if (event.shiftKey || event.metaKey || event.ctrlKey) return;
          const key = event.key.toLowerCase();
          if (
            !["arrowup", "arrowdown", "j", "k", "home", "end"].includes(key) ||
            !details.files.length
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          const rows = Array.from(
            event.currentTarget.querySelectorAll<HTMLButtonElement>(".changed-file"),
          ).filter((row) => row.offsetParent !== null);
          if (!rows.length) return;
          const index = rows.findIndex((row) => row.dataset.filePath === selectedPath);
          const next =
            key === "home"
              ? 0
              : key === "end"
                ? rows.length - 1
                : nextItemIndex(index, rows.length, key === "arrowup" || key === "k");
          const row = rows[next];
          onFile(row.dataset.filePath!);
          row?.focus({ preventScroll: true });
          row?.scrollIntoView({ block: "nearest" });
        }}
      >
        {details.files.length ? (
          <ul className="changed-files">
            {tree ? (
              <FolderRows
                node={buildFileTree(details.files)}
                descending={descending}
                renderFile={renderFile}
                path="folders:commit"
                prefix=""
                group="commit"
              />
            ) : (
              [...details.files]
                .sort((a, b) => (descending ? -1 : 1) * collator.compare(a.path, b.path))
                .map(renderFile)
            )}
          </ul>
        ) : (
          <p className="files-empty">{t("commitDetails.noFileChanges")}</p>
        )}
      </div>
      {menu && fileMenu && (
        <div
          ref={menuRef}
          className="file-stash-menu"
          role="menu"
          aria-label={t("file.actions")}
          style={{ left: menu.x, top: menu.y }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Escape" || event.key === "Tab") {
              event.preventDefault();
              menu.trigger.focus();
              setMenu(null);
            }
            if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
              event.preventDefault();
              const buttons = Array.from(
                event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
              );
              const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
              buttons[
                event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? buttons.length - 1
                    : nextItemIndex(index, buttons.length, event.key === "ArrowUp")
              ]?.focus();
            }
          }}
        >
          {onFileHistory &&
            (
              [
                ["history", "file.history"],
                ["blame", "file.blame"],
              ] as const
            ).map(([view, label]) => (
              <button
                key={view}
                role="menuitem"
                onClick={() => {
                  onFileHistory(menu.file.path, view);
                  setMenu(null);
                }}
              >
                {t(label)}
              </button>
            ))}
          {onRestore && (
            <button
              role="menuitem"
              disabled={restoreDisabled || menu.file.status === "deleted"}
              title={
                menu.file.status === "deleted" ? t("commitDetails.fileDeletedInCommit") : undefined
              }
              onClick={() => {
                onRestore(menu.file);
                menu.trigger.focus();
                setMenu(null);
              }}
            >
              {t("commitDetails.restoreFileFromCommit")}
            </button>
          )}
          {onRemoveFromStash && (
            <button
              role="menuitem"
              disabled={restoreDisabled || details.files.length < 2}
              title={details.files.length < 2 ? t("stash.removeFileOnlyOne") : undefined}
              onClick={() => {
                onRemoveFromStash(menu.file);
                menu.trigger.focus();
                setMenu(null);
              }}
            >
              {t("stash.removeFile")}
            </button>
          )}
          {repositoryPath &&
            (
              [
                ["editor", "file.openInExternalEditor"],
                ["default", "file.openWithDefaultApp"],
              ] as const
            ).map(([target, label]) => (
              <button
                key={target}
                role="menuitem"
                disabled={menu.file.status === "deleted"}
                title={
                  menu.file.status === "deleted"
                    ? t("commitDetails.fileDeletedInCommit")
                    : t("file.openWorkingCopyHint")
                }
                onClick={() => {
                  const path = menu.file.path;
                  menu.trigger.focus();
                  setMenu(null);
                  (target === "editor"
                    ? openInExternalEditor(repositoryPath, [path])
                    : openWithDefaultApp(repositoryPath, [path])
                  ).catch((cause) => showToast({ text: String(cause), error: true }));
                }}
              >
                {t(label)}
              </button>
            ))}
        </div>
      )}
    </>
  );
}

export default function CommitDetailsPanel({
  stash = false,
  onStashRewritten,
  onFileHistory,
  repositoryPath,
  commitId,
  selectedPath,
  onFile,
  onWorktree,
  onCheckout,
  onExplain,
  githubRepository,
  changes,
  operation,
  busy,
  onBusyChange,
  onRefresh,
}: {
  stash?: boolean;
  onStashRewritten?: (id: string) => void;
  onFileHistory?: (path: string, view: "history" | "blame") => void;
  repositoryPath: string;
  commitId: string;
  selectedPath: string | null;
  onFile: (path: string) => void;
  onWorktree: () => void;
  onCheckout?: () => void;
  onExplain?: () => void;
  githubRepository?: string | null;
  changes: WorktreeChanges | null;
  operation: { current: boolean };
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onRefresh: () => void;
}) {
  const { t, message } = useI18n();
  const [restoreFile, setRestoreFile] = useState<ChangedFile | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState("");
  const restoreDialog = useRef<HTMLDialogElement>(null);
  const restoreId = useId();
  useEffect(() => {
    if (restoreFile) restoreDialog.current?.showModal();
    else restoreDialog.current?.close();
  }, [restoreFile]);
  // Local changes are overwritten only when the dialog has warned about them.
  const localChanges =
    !!restoreFile &&
    !!changes &&
    [...changes.staged, ...changes.unstaged, ...changes.conflicts].some(
      (file) => file.path === restoreFile.path,
    );
  async function restore() {
    if (!restoreFile || operation.current) return;
    operation.current = true;
    onBusyChange(true);
    setRestoring(true);
    setRestoreError("");
    try {
      await invoke<WorktreeChanges>("repository_restore_files", {
        path: repositoryPath,
        commitId,
        paths: [restoreFile.path],
        overwrite: localChanges,
      });
      showToast({ text: t("commitDetails.fileRestored", { commit: commitId.slice(0, 7) }) });
      setRestoreFile(null);
    } catch (cause) {
      setRestoreError(String(cause));
    } finally {
      operation.current = false;
      onBusyChange(false);
      setRestoring(false);
      onRefresh();
    }
  }
  // Removing a file from a stash rewrites it: the panel then follows the new stash commit.
  const [removeFile, setRemoveFile] = useState<ChangedFile | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState("");
  const removeDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (removeFile) removeDialog.current?.showModal();
    else removeDialog.current?.close();
  }, [removeFile]);
  async function removeFromStash() {
    if (!removeFile || operation.current) return;
    operation.current = true;
    onBusyChange(true);
    setRemoving(true);
    setRemoveError("");
    try {
      const id = await invoke<string>("repository_stash_remove_file", {
        path: repositoryPath,
        id: commitId,
        file: removeFile.path,
      });
      showToast({ text: t("stash.fileRemoved") });
      setRemoveFile(null);
      onStashRewritten?.(id);
    } catch (cause) {
      setRemoveError(String(cause));
    } finally {
      operation.current = false;
      onBusyChange(false);
      setRemoving(false);
      onRefresh();
    }
  }
  const [details, setDetails] = useState<CommitDetails | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setDetails(null);
    setError("");
    invoke<CommitDetails>("repository_commit_details", { path: repositoryPath, commitId })
      .then((result) => {
        if (active) setDetails(result);
      })
      .catch((cause) => {
        if (active) setError(String(cause));
      });
    return () => {
      active = false;
    };
  }, [repositoryPath, commitId, retry]);
  return (
    <aside
      className="commit-details-panel changes-panel"
      aria-label={t("commitDetails.selectedLabel")}
      aria-busy={!details && !error}
    >
      <header className="commit-details-heading">
        <h2 className="sr-only">{t("commitDetails.title")}</h2>
        <CopyButton value={commitId} label={t("commit.copySha")}>
          <code title={commitId}>{commitId.slice(0, 7)}</code>
          <Icon name="copy" size={12} />
        </CopyButton>
        {onExplain && (
          <button
            className="icon-button commit-explain"
            onClick={onExplain}
            title={t("graph.menu.explainCommit")}
            aria-label={t("graph.menu.explainCommit")}
          >
            <Icon name="sparkles" size={14} />
          </button>
        )}
        {onCheckout && (
          <button className="commit-checkout" onClick={onCheckout}>
            {t("commit.checkoutShort")}
          </button>
        )}
        <button
          className="icon-button"
          onClick={onWorktree}
          title={t("commitDetails.returnToLocalChanges")}
          aria-label={t("commitDetails.returnToLocalChanges")}
        >
          <Icon name="x" />
        </button>
      </header>
      {error ? (
        <div className="error changes-error" role="alert">
          <strong>{t("commitDetails.error.readFailed")}</strong>
          <p>{message(error)}</p>
          <button onClick={() => setRetry((value) => value + 1)}>{t("common.retry")}</button>
        </div>
      ) : details ? (
        <CommitDetailsContent
          repositoryPath={repositoryPath}
          onFileHistory={onFileHistory}
          details={details}
          selectedPath={selectedPath}
          onFile={onFile}
          githubRepository={githubRepository}
          onRestore={(file) => {
            setRestoreError("");
            setRestoreFile(file);
          }}
          restoreDisabled={busy || !changes || changes.bare || changes.conflicts.length > 0}
          onRemoveFromStash={
            stash
              ? (file) => {
                  setRemoveError("");
                  setRemoveFile(file);
                }
              : undefined
          }
        />
      ) : (
        <p className="files-empty" role="status">
          {t("commitDetails.loading")}
        </p>
      )}
      <dialog
        ref={restoreDialog}
        className="discard-hunk-dialog"
        aria-labelledby={`${restoreId}-title`}
        onCancel={(event) => {
          event.preventDefault();
          if (!restoring) setRestoreFile(null);
        }}
      >
        <h2 id={`${restoreId}-title`}>{t("commitDetails.restoreFileConfirm")}</h2>
        {restoreFile && <code>{restoreFile.path}</code>}
        <p>
          {localChanges
            ? t("commitDetails.restoreDescription", { commit: commitId.slice(0, 7) })
            : t("commitDetails.restoreUnstagedDescription", { commit: commitId.slice(0, 7) })}
        </p>
        {restoreError && (
          <div className="error" role="alert">
            <p>{message(restoreError)}</p>
          </div>
        )}
        <footer>
          <button autoFocus disabled={restoring} onClick={() => setRestoreFile(null)}>
            {t("common.cancel")}
          </button>
          <button
            className={localChanges ? "discard-hunk" : "primary"}
            disabled={restoring || (busy && !restoring)}
            onClick={() => void restore()}
          >
            {restoring ? t("operation.inProgress") : t("commitDetails.restoreFile")}
          </button>
        </footer>
      </dialog>
      <dialog
        ref={removeDialog}
        className="discard-hunk-dialog"
        aria-labelledby={`${restoreId}-remove-title`}
        onCancel={(event) => {
          event.preventDefault();
          if (!removing) setRemoveFile(null);
        }}
      >
        <h2 id={`${restoreId}-remove-title`}>{t("stash.removeFileConfirm")}</h2>
        {removeFile && <code>{removeFile.path}</code>}
        <p>{t("stash.removeFileDescription")}</p>
        {removeError && (
          <div className="error" role="alert">
            <p>{message(removeError)}</p>
          </div>
        )}
        <footer>
          <button autoFocus disabled={removing} onClick={() => setRemoveFile(null)}>
            {t("common.cancel")}
          </button>
          <button
            className="discard-hunk"
            disabled={removing || (busy && !removing)}
            onClick={() => void removeFromStash()}
          >
            {removing ? t("operation.inProgress") : t("stash.removeFile")}
          </button>
        </footer>
      </dialog>
    </aside>
  );
}
