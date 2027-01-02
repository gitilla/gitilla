import type { MenuOptions } from "@tauri-apps/api/menu";
import type { Worktree } from "./worktrees";
import type { WorktreeSource } from "./WorktreeControls";
import type { StashAction } from "./StashControls";
import type { ResetMode } from "./BranchDialog";

export type Commit = {
  id: string;
  parents: string[];
  subject: string;
  author: string;
  authorEmail?: string;
  timestamp: number;
};
export type GitRef = {
  name: string;
  kind: string;
  target: string;
  current: boolean;
  annotated?: boolean;
  upstream?: string;
};
export type WorkInProgress = {
  staged: number;
  unstaged: number;
  untracked: number;
  conflicts: number;
  files: number;
  added?: number;
  removed?: number;
  parent: string | null;
};
export type History = {
  commits: Commit[];
  refs: GitRef[];
  wip: WorkInProgress | null;
  hasMore: boolean;
  githubRepository?: string | null;
};

export type SharedGraphProps = {
  branchMenuItems?: (kind: "local" | "remote", name: string) => MenuOptions["items"];
  worktrees?: Worktree[];
  onOpenWorktree?: (path: string) => void;
  onCreateWorktree?: (source: WorktreeSource) => void;
  onStashAction?: (id: string, action: StashAction) => void;
  stashDisabled?: boolean;
  onCheckoutRef?: (reference: GitRef) => void;
  onMerge?: (reference: GitRef, x: number, y: number) => void;
  mergeItems?: (reference: GitRef) => NonNullable<MenuOptions["items"]>;
  mergeDisabled?: boolean;
  compact?: boolean;
  onCheckoutCommit?: (id: string) => void;
  onTag?: (id: string) => void;
  onTagMenu?: (name: string, x: number, y: number) => void;
  onReset?: (id: string, mode: ResetMode) => void;
  active?: boolean;
  selected: string | null;
  worktreeSelected?: boolean;
  onSelect: (id: string) => void;
  onBisect?: (ids: string[]) => void;
  onReword?: (id: string) => void;
  onSquash?: (ids: string[]) => void;
  onDrop?: (ids: string[], onto: string) => void;
  onExplain?: (ids: string[]) => void;
  tagDisabled?: boolean;
};
