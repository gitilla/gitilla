import { aheadBehind, type RefSync } from "./refLabels";
import { worktreeNodeId, type Worktree } from "./worktrees";
import { layoutGraph, firstParentIds, strandNames, remoteBranchName } from "./graph";
import type { GitRef, History } from "./HistoryGraph";

type GraphDisplayOptions = {
  hiddenBranches: string[];
  showTags: boolean;
  showStashes: boolean;
  fuseRemotes: boolean;
};

export function buildGraphModel(
  history: History,
  worktrees: Worktree[],
  { hiddenBranches, showTags, showStashes, fuseRemotes }: GraphDisplayOptions,
) {
  const wip = history.wip;
  const dirty = !!wip && wip.files > 0;
  const commitIds = new Set(history.commits.map((commit) => commit.id));
  const nodes = [
    ...(dirty
      ? [
          {
            id: "work-in-progress",
            parents: wip.parent && commitIds.has(wip.parent) ? [wip.parent] : [],
          },
        ]
      : []),
    // Other worktrees with changes get their own WIP row, linked to the commit they have checked out.
    ...worktrees
      .filter((worktree) => commitIds.has(worktree.head))
      .map((worktree) => ({ id: worktreeNodeId(worktree.path), parents: [worktree.head] })),
    ...history.commits,
  ];
  // Rows above the first commit: the working directory and the other worktrees' WIP rows.
  const lead = nodes.length - history.commits.length;
  const worktreeByNode = new Map(
    worktrees.map((worktree) => [worktreeNodeId(worktree.path), worktree]),
  );
  const currentBranch = history.refs.find(
    (reference) => reference.kind === "local" && reference.current,
  );
  const currentBranchTarget = currentBranch?.target;
  const head =
    currentBranchTarget ??
    history.refs.find((reference) => reference.kind === "head")?.target ??
    history.wip?.parent ??
    null;
  const focusedIds = firstParentIds(history.commits, head);
  const layout = layoutGraph(
    nodes,
    dirty && wip.parent === head ? new Set([...focusedIds, "work-in-progress"]) : focusedIds,
  );
  const positions = new Map(nodes.map((node, index) => [node.id, index]));
  const strandTips = new Map<number, number>();
  for (let index = 0; index < layout.rows.length; index++) {
    const color = layout.rows[index].color;
    if (!strandTips.has(color)) strandTips.set(color, index);
  }
  const hiddenSet = new Set(hiddenBranches);
  const allRefs = new Map<string, GitRef[]>();
  // Hidden branches do not name lines either, so main's merged history stays grey instead of taking their color.
  for (const reference of history.refs) {
    if (hiddenSet.has(`${reference.kind}:${reference.name}`)) continue;
    let list = allRefs.get(reference.target);
    if (!list) allRefs.set(reference.target, (list = []));
    list.push(reference);
  }
  const remotes = [
    ...new Set(
      history.refs
        .filter((reference) => reference.kind === "remote")
        .map((reference) => reference.name.split("/")[0]),
    ),
  ];
  const names = strandNames(nodes, layout.rows, allRefs, remotes);
  const headPos = head ? positions.get(head) : undefined;
  const headStrand = headPos !== undefined ? layout.rows[headPos].color : null;
  if (headStrand !== null && !names.has(headStrand)) {
    names.set(headStrand, currentBranch?.name ?? "HEAD");
  }
  const subjects = new Map(history.commits.map((commit) => [commit.id, commit.subject]));
  const refsByTarget = new Map<string, GitRef[]>();
  for (const reference of history.refs) {
    if (hiddenSet.has(`${reference.kind}:${reference.name}`)) continue;
    if ((reference.kind === "tag" && !showTags) || (reference.kind === "stash" && !showStashes)) {
      continue;
    }
    if (reference.kind === "head" && reference.target === currentBranchTarget) continue;
    let refs = refsByTarget.get(reference.target);
    if (!refs) refsByTarget.set(reference.target, (refs = []));
    const subject = reference.kind === "stash" ? subjects.get(reference.target) : undefined;
    const displayReference = subject
      ? { ...reference, name: subject.replace(/^On [^:]+: /, "") || subject }
      : reference;
    if (reference.current) {
      refs.unshift(displayReference);
    } else {
      refs.push(displayReference);
    }
  }
  // Each local branch against the remote branch it tracks, or else its copy on a remote (origin first): same commit, commits apart, or never pushed.
  const copies = new Map<string, GitRef[]>();
  const remotesByName = new Map<string, GitRef>();
  for (const reference of history.refs)
    if (reference.kind === "remote" && !reference.name.endsWith("/HEAD")) {
      remotesByName.set(reference.name, reference);
      const name = remoteBranchName(reference.name, remotes);
      let list = copies.get(name);
      if (!list) copies.set(name, (list = []));
      list.push(reference);
    }
  const syncs = new Map<string, RefSync>();
  if (remotes.length) {
    for (const local of history.refs) {
      if (local.kind !== "local") continue;
      const tracked = local.upstream ? remotesByName.get(local.upstream) : undefined;
      const localCopies = copies.get(local.name);
      const copy =
        tracked ??
        localCopies?.find((reference) => reference.name.startsWith("origin/")) ??
        localCopies?.[0];
      if (!copy) {
        syncs.set(local.name, { state: "unpublished" });
        continue;
      }
      if (copy.target === local.target) {
        syncs.set(local.name, { state: "synced", remote: copy.name });
        continue;
      }
      const counts = aheadBehind(history.commits, local.target, copy.target);
      if (counts && (counts[0] || counts[1])) {
        syncs.set(local.name, {
          state: "diverged",
          remote: copy.name,
          ahead: counts[0],
          behind: counts[1],
        });
      }
    }
  }
  // A local branch and its remote on the same commit read as one label.
  if (fuseRemotes) {
    const syncedRemotes = new Set<string>();
    for (const [target, refs] of refsByTarget) {
      const locals = new Set(
        refs.filter((reference) => reference.kind === "local").map((reference) => reference.name),
      );
      if (!locals.size) continue;
      const kept = refs.filter((reference) => {
        if (reference.kind !== "remote" || reference.name.endsWith("/HEAD")) return true;
        const name = remoteBranchName(reference.name, remotes);
        if (!locals.has(name) || syncedRemotes.has(`${target}:${name}`)) return true;
        syncedRemotes.add(`${target}:${name}`);
        return false;
      });
      refsByTarget.set(target, kept);
    }
  }
  return {
    nodes,
    lead,
    worktreeByNode,
    head,
    focusedIds,
    layout,
    positions,
    strandTips,
    allRefs,
    names,
    refsByTarget,
    syncs,
  };
}
