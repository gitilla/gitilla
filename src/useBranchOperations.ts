import { useI18n } from "./i18n";
import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { History, GitRef } from "./historyTypes";
import type { ResetMode } from "./BranchDialog";
import type { BranchWorktree } from "./BranchWorktreeDialog";
import { blockedByLocalChanges, type BlockedCheckout } from "./CheckoutStashDialog";
import type { Stash } from "./StashControls";
import { requestUndo } from "./UndoControls";
import { showToast } from "./Toasts";

type BranchOperationOptions = {
  repositoryPath: string;
  operation: { current: boolean };
  disabled: boolean;
  history: History | null;
  onBusyChange: (busy: boolean) => void;
  onCheckout: () => void;
  onRefresh: () => void;
};

export function useBranchOperations({
  repositoryPath,
  operation,
  disabled,
  history,
  onBusyChange,
  onCheckout,
  onRefresh,
}: BranchOperationOptions) {
  const { t, message } = useI18n();
  const [heldBranch, setHeldBranch] = useState<{ name: string; worktree: BranchWorktree } | null>(
    null,
  );
  // Git refuses a branch that another worktree has checked out; finding which one turns its error into a choice.
  const findBranchWorktree = (name: string) =>
    invoke<BranchWorktree | null>("repository_branch_worktree", {
      path: repositoryPath,
      name,
    }).catch(() => null);
  async function checkoutReference(reference: GitRef) {
    if (operation.current || disabled || reference.current) {
      return;
    }
    operation.current = true;
    onBusyChange(true);
    try {
      // A remote branch checks out as the local branch the backend picked, which may carry the remote's name.
      const result = await invoke<{ branch: string | null }>("repository_branch", {
        path: repositoryPath,
        action: "checkout",
        kind: reference.kind,
        name: reference.name,
        newName: "",
      });
      onCheckout();
      showToast({
        text: t("repository.checkoutNamed", { name: result.branch ?? reference.name }),
        action: { label: "undo.undo", run: () => requestUndo(repositoryPath, "checkout") },
      });
    } catch (error) {
      if (blockedByLocalChanges(error)) {
        setBlockedCheckout({
          label: reference.name,
          request: { action: "checkout", kind: reference.kind, name: reference.name, newName: "" },
        });
        return;
      }
      const worktree = reference.kind === "local" ? await findBranchWorktree(reference.name) : null;
      if (worktree) {
        setHeldBranch({ name: reference.name, worktree });
      } else {
        showToast({ text: message(String(error)), error: true });
      }
    } finally {
      operation.current = false;
      onBusyChange(false);
      onRefresh();
    }
  }
  const [blockedCheckout, setBlockedCheckout] = useState<BlockedCheckout | null>(null);
  // Stashes everything, checks out, and pops the stash back on the target when asked; a failed checkout gets the changes back.
  async function stashAndCheckout(reapply: boolean) {
    if (!blockedCheckout || operation.current) return;
    const { label, request } = blockedCheckout;
    operation.current = true;
    onBusyChange(true);
    try {
      const listStashes = () => invoke<Stash[]>("repository_stashes", { path: repositoryPath });
      const before = new Set((await listStashes()).map((entry) => entry.id));
      await invoke("repository_stash_create", {
        path: repositoryPath,
        message: t("branch.stash.message", { name: label }),
        paths: null,
      });
      const id = (await listStashes()).find((entry) => !before.has(entry.id))?.id;
      try {
        await invoke("repository_branch", { path: repositoryPath, ...request });
      } catch (error) {
        if (id) {
          await invoke("repository_stash_action", {
            path: repositoryPath,
            id,
            action: "pop",
          }).catch(() => undefined);
        }
        throw error;
      }
      setBlockedCheckout(null);
      onCheckout();
      if (reapply && id) {
        const { conflicts } = await invoke<{ conflicts: boolean }>("repository_stash_action", {
          path: repositoryPath,
          id,
          action: "pop",
        });
        showToast({
          text: t(conflicts ? "branch.stash.conflicts" : "branch.stash.reapplied", { name: label }),
          error: conflicts,
        });
      } else {
        showToast({ text: t("branch.stash.kept", { name: label }) });
      }
    } catch (error) {
      setBlockedCheckout(null);
      showToast({ text: message(String(error)), error: true });
    } finally {
      operation.current = false;
      onBusyChange(false);
      onRefresh();
    }
  }

  async function resolveHeldBranch(choice: "detach" | "prune") {
    if (!heldBranch || operation.current) return;
    const { name, worktree } = heldBranch;
    operation.current = true;
    onBusyChange(true);
    try {
      if (choice === "prune") {
        await invoke("repository_prune_worktrees", { path: repositoryPath });
      }
      await invoke(
        "repository_branch",
        choice === "prune"
          ? { path: repositoryPath, action: "checkout", kind: "local", name, newName: "" }
          : {
              path: repositoryPath,
              action: "checkout",
              kind: "commit",
              name: worktree.head,
              newName: "",
            },
      );
      setHeldBranch(null);
      onCheckout();
      showToast({
        text: t("repository.checkoutNamed", {
          name: choice === "prune" ? name : worktree.head.slice(0, 7),
        }),
      });
    } catch (error) {
      setHeldBranch(null);
      showToast({ text: message(String(error)), error: true });
    } finally {
      operation.current = false;
      onBusyChange(false);
      onRefresh();
    }
  }

  // Soft and mixed keep every change and can be undone, so the menu runs them without a dialog.
  async function resetTo(id: string, mode: ResetMode) {
    if (operation.current || disabled) return;
    operation.current = true;
    onBusyChange(true);
    try {
      await invoke("repository_branch", {
        path: repositoryPath,
        action: "reset",
        kind: "commit",
        name: id,
        newName: mode,
      });
      onCheckout();
      showToast({
        text: t("reset.done", {
          branch: history?.refs.find((ref) => ref.kind === "local" && ref.current)?.name ?? "HEAD",
          mode: mode[0].toUpperCase() + mode.slice(1),
          commit: id.slice(0, 7),
        }),
        action: { label: "undo.undo", run: () => requestUndo(repositoryPath, "reset") },
      });
    } catch (error) {
      showToast({ text: message(String(error)), error: true });
    } finally {
      operation.current = false;
      onBusyChange(false);
      onRefresh();
    }
  }

  return {
    checkoutReference,
    resetTo,
    heldBranch,
    setHeldBranch,
    resolveHeldBranch,
    blockedCheckout,
    setBlockedCheckout,
    stashAndCheckout,
  };
}
