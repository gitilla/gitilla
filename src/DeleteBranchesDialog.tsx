import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { invoke } from "@tauri-apps/api/core";
import { decodeMessage, useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { showToast } from "./Toasts";
import { requestUndo } from "./UndoControls";
import { branchColorIndex, remoteBranchName } from "./graph";
import "./RepositoryDialogs.css";

export type BranchKey = `${"local" | "remote"}:${string}`;
type BranchLoss = {
  name: string;
  merged: boolean;
  onlyHere: number;
  commits: { shortSha: string; subject: string }[];
};

export default function DeleteBranchesDialog({
  branches,
  repositoryPath,
  busy,
  operation,
  onBusyChange,
  onClose,
  onRefresh,
}: {
  branches: BranchKey[];
  repositoryPath: string;
  busy: boolean;
  operation: { current: boolean };
  onBusyChange: (busy: boolean) => void;
  onClose: (deleted: boolean) => void;
  onRefresh: () => void;
}) {
  const { t, message } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [unmerged, setUnmerged] = useState<string[]>([]);
  const [force, setForce] = useState(false);
  const [error, setError] = useState("");
  const [losses, setLosses] = useState<BranchLoss[] | null>(null);
  const remote = branches.some((key) => key.startsWith("remote:"));
  useEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement as HTMLElement | null;
    element.showModal();
    element.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => {
      element.close();
      previous?.focus();
    };
  }, []);
  // Say what would be lost before the click, not after git refuses it.
  useEffect(() => {
    let current = true;
    invoke<BranchLoss[]>("repository_branch_deletion_preview", { path: repositoryPath, branches })
      .then((value) => {
        if (!current) return;
        setLosses(value);
        setUnmerged(value.filter((loss) => !loss.merged).map((loss) => loss.name));
      })
      .catch(() => {
        if (current) setLosses([]);
      });
    return () => {
      current = false;
    };
  }, [repositoryPath, branches]);
  const lossOf = (name: string) => losses?.find((loss) => loss.name === name);
  return (
    <dialog
      ref={dialog}
      className="git-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!operation.current) onClose(false);
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <form
        aria-busy={busy}
        onSubmit={async (event) => {
          event.preventDefault();
          if (operation.current || busy) return;
          operation.current = true;
          onBusyChange(true);
          setError("");
          let deleted = false;
          try {
            await invoke("repository_delete_branches", {
              path: repositoryPath,
              branches,
              force,
              confirmed: true,
            });
            deleted = true;
          } catch (cause) {
            const coded = decodeMessage(cause);
            if (coded?.key === "branch.error.unmerged") setUnmerged(coded.params.names.split(", "));
            else setError(String(cause));
          } finally {
            operation.current = false;
            onBusyChange(false);
            onRefresh();
          }
          if (deleted) {
            showToast({
              text: t("branchDelete.deletedCount", { count: branches.length }),
              action: remote
                ? undefined
                : { label: "undo.undo", run: () => requestUndo(repositoryPath, "branch-delete") },
            });
            onClose(true);
          }
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name="trash-2" size={14} />
          </span>
          <div>
            <h2 id={titleId}>{t("branchDelete.title", { count: branches.length })}</h2>
            <p>{remote ? t("common.cannotBeUndone") : t("branchDelete.undoHint")}</p>
          </div>
        </header>
        <fieldset disabled={busy}>
          <ul className="branch-delete-list">
            {branches.map((key) => {
              const [kind, ...parts] = key.split(":");
              const name = parts.join(":");
              return (
                <li key={key}>
                  <span
                    className="ref-dot"
                    style={
                      {
                        "--lane": `var(--lane-${branchColorIndex(kind === "remote" ? remoteBranchName(name) : name)})`,
                      } as CSSProperties
                    }
                  />
                  <span className="ref-name">{name}</span>
                  {kind === "remote" ? (
                    <small>{t("common.remoteLower")}</small>
                  ) : (
                    <BranchLossSummary loss={lossOf(name)} />
                  )}
                </li>
              );
            })}
          </ul>
          {remote && (
            <p className="dialog-note is-warning">
              <Icon name="info" size={14} />
              {t("branchDelete.remoteWarning")}
            </p>
          )}
          {losses
            ?.filter((loss) => loss.onlyHere > 0)
            .map((loss) => (
              <div key={loss.name} className="dialog-note is-danger branch-loss" role="alert">
                <Icon name="info" size={14} />
                <div>
                  <p>{t("branchDelete.onlyHere", { count: loss.onlyHere, name: loss.name })}</p>
                  <ul>
                    {loss.commits.map((commit) => (
                      <li key={commit.shortSha}>
                        <code>{commit.shortSha}</code> {commit.subject}
                      </li>
                    ))}
                    {loss.onlyHere > loss.commits.length && (
                      <li>
                        {t("push.rejected.more", { count: loss.onlyHere - loss.commits.length })}
                      </li>
                    )}
                  </ul>
                </div>
              </div>
            ))}
          {unmerged.length > 0 && !losses?.some((loss) => loss.onlyHere > 0) && (
            <p className="dialog-note is-warning">
              <Icon name="info" size={14} />
              {t("branchDelete.unmerged", { count: unmerged.length, names: unmerged.join(", ") })}
            </p>
          )}
          {unmerged.length > 0 && (
            <label className="reset-mode is-danger">
              <input
                type="checkbox"
                checked={force}
                onChange={(event) => setForce(event.target.checked)}
              />
              <span>
                {t(
                  unmerged.length === 1
                    ? "branchDelete.deleteAnyway"
                    : "branchDelete.deleteUnmergedAnyway",
                )}
              </span>
            </label>
          )}
          {error && (
            <p className="error" role="alert">
              {message(error)}
            </p>
          )}
          <footer>
            <span className="dialog-spacer" />
            <button type="button" data-autofocus onClick={() => onClose(false)}>
              {t("common.cancel")}
            </button>
            <button className="dialog-danger" disabled={unmerged.length > 0 && !force}>
              {busy ? t("common.pleaseWait") : t("common.delete")}
            </button>
          </footer>
        </fieldset>
      </form>
    </dialog>
  );
}

function BranchLossSummary({ loss }: { loss?: BranchLoss }) {
  const { t } = useI18n();
  if (!loss) return null;
  return loss.onlyHere > 0 ? (
    <small className="branch-loss-count">
      {t("branchDelete.commitsOnlyHere", { count: loss.onlyHere })}
    </small>
  ) : (
    <small>{t("branchDelete.nothingLost")}</small>
  );
}
