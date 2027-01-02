export type GraphNode = { id: string; parents: string[] };
export type GraphRow = {
  lane: number;
  color: number;
  incoming: boolean;
  parents: { lane: number; via: number; color: number }[];
};

// Lanes stay fixed between rows: a convergence frees its lane without shifting the others.
// Pinned ids (HEAD's first parents) always use lane 0 and one shared color, so the current branch never looks like a side branch.
export function layoutGraph(
  nodes: GraphNode[],
  pinned: ReadonlySet<string> = new Set(),
): { rows: GraphRow[]; lanes: number } {
  const active: ({ id: string; color: number } | null)[] = [];
  const rows: GraphRow[] = [];
  let nextColor = 0;
  let pinnedColor = -1;
  let lanes = 1;
  const allocate = (id: string, color: number) => {
    let lane =
      pinned.has(id) && !active[0]
        ? 0
        : active.findIndex((item, index) => item === null && (!pinned.size || index > 0));
    if (lane < 0) lane = Math.max(active.length, pinned.size ? 1 : 0);
    while (active.length < lane) active.push(null);
    active[lane] = { id, color };
    return lane;
  };

  for (const node of nodes) {
    let lane = active.findIndex((item) => item?.id === node.id);
    const incoming = lane >= 0;
    if (pinned.has(node.id) && pinnedColor < 0) pinnedColor = nextColor++;
    if (lane < 0) lane = allocate(node.id, pinned.has(node.id) ? pinnedColor : nextColor++);
    else if (lane > 0 && pinned.has(node.id) && !active[0]) lane = 0;
    const color = pinned.has(node.id) ? pinnedColor : active[lane]!.color;
    const parents: GraphRow["parents"] = [];
    // Incoming branch lanes join at this commit, never at an earlier child row.
    for (let index = 0; index < active.length; index++) {
      if (active[index]?.id === node.id) active[index] = null;
    }
    node.parents.forEach((id, index) => {
      let parentLane = index === 0 ? -1 : active.findIndex((item) => item?.id === id);
      if (parentLane < 0) {
        const parentColor = index === 0 ? color : nextColor++;
        if (index === 0) {
          parentLane = lane;
          active[parentLane] = { id, color: parentColor };
        } else {
          parentLane = allocate(id, parentColor);
        }
      }
      parents.push({ lane: parentLane, via: parentLane, color: active[parentLane]!.color });
    });
    lanes = Math.max(lanes, lane + 1, active.length);
    rows.push({ lane, color, incoming, parents });
    while (active.length && active[active.length - 1] === null) active.pop();
  }
  const positions = new Map(nodes.map((node, index) => [node.id, index]));
  rows.forEach((row, index) =>
    row.parents.forEach((parent, parentIndex) => {
      const target = positions.get(nodes[index].parents[parentIndex]);
      if (target !== undefined) parent.lane = rows[target].lane;
    }),
  );
  return { rows, lanes };
}

/** Branch colors follow the name, so a branch keeps its color across reloads, filters and panels. */
export function branchColorIndex(name: string, palette = 7): number {
  const short = name.replace(/^refs\/(heads|remotes)\//, "");
  if (/^(main|master|trunk)$/.test(short)) return 0;
  let hash = 5381;
  for (const char of short) hash = (hash * 33 + char.charCodeAt(0)) >>> 0;
  return 1 + (hash % (palette - 1));
}

/** Names each color strand after the first branch label found along it; strands without one stay unnamed (drawn grey). */
export function strandNames(
  nodes: GraphNode[],
  rows: GraphRow[],
  refs: ReadonlyMap<string, readonly { name: string; kind: string }[]>,
  remotes: readonly string[] = ["origin"],
): Map<number, string> {
  const names = new Map<number, string>();
  nodes.forEach((node, index) => {
    const color = rows[index]?.color;
    if (color === undefined || names.has(color)) return;
    const labels = refs.get(node.id) ?? [];
    const local = labels.find((reference) => reference.kind === "local");
    const remote = labels.find(
      (reference) => reference.kind === "remote" && !reference.name.endsWith("/HEAD"),
    );
    if (local) names.set(color, local.name);
    else if (remote) names.set(color, remoteBranchName(remote.name, remotes));
  });
  return names;
}
export function remoteBranchName(name: string, remotes: readonly string[] = ["origin"]) {
  const remote = remotes.find((item) => name.startsWith(`${item}/`));
  return remote ? name.slice(remote.length + 1) : name.slice(name.indexOf("/") + 1);
}

// Edges leave and enter a commit horizontally and turn on a quarter circle, so forks and merges read like rails.
export function graphEdgePath(
  start: { x: number; y: number },
  viaX: number,
  end: { x: number; y: number },
  bend: number,
): string {
  const radius = Math.min(
    bend,
    ...[start.x, end.x].filter((value) => value !== viaX).map((value) => Math.abs(viaX - value)),
  );
  let path = `M ${start.x} ${start.y}`;
  if (start.x !== viaX)
    path += ` H ${viaX - Math.sign(viaX - start.x) * radius} Q ${viaX} ${start.y}, ${viaX} ${start.y + radius}`;
  if (viaX !== end.x)
    return `${path} V ${end.y - radius} Q ${viaX} ${end.y}, ${viaX + Math.sign(end.x - viaX) * radius} ${end.y} H ${end.x}`;
  return `${path} V ${end.y}`;
}

export type GraphVisibility = { tags: boolean; stashes: boolean; hiddenBranches?: string[] };
export function readGraphVisibility(raw: string | null): GraphVisibility {
  try {
    const saved = JSON.parse(raw ?? "null");
    return {
      tags: saved?.tags !== false,
      stashes: saved?.stashes !== false,
      ...(Array.isArray(saved?.hiddenBranches)
        ? {
            hiddenBranches: [
              ...new Set<string>(
                saved.hiddenBranches.filter(
                  (key: unknown) => typeof key === "string" && /^(local|remote):.+/.test(key),
                ),
              ),
            ],
          }
        : {}),
    };
  } catch {
    return { tags: true, stashes: true };
  }
}

// A local branch and its remote copies draw one line, so hiding the branch hides them too or the line would stay.
export function branchVisibilityKeys(
  kind: "local" | "remote",
  names: readonly string[],
  refs: readonly { name: string; kind: string }[],
): string[] {
  const keys = names.map((name) => `${kind}:${name}`);
  if (kind === "remote") return keys;
  const remotes = [
    ...new Set(
      refs
        .filter((reference) => reference.kind === "remote")
        .map((reference) => reference.name.split("/")[0]),
    ),
  ];
  const wanted = new Set(names);
  const copies = refs.filter(
    (reference) =>
      reference.kind === "remote" &&
      !reference.name.endsWith("/HEAD") &&
      wanted.has(remoteBranchName(reference.name, remotes)),
  );
  return [...keys, ...copies.map((reference) => `remote:${reference.name}`)];
}

export function isHiddenGraphSelection(
  selected: string | null,
  refs: { target: string; kind: string }[],
  visibility: GraphVisibility,
): boolean {
  const targets = refs.filter((reference) => reference.target === selected);
  return (
    targets.length > 0 &&
    targets.every(
      (reference) =>
        (reference.kind === "tag" && !visibility.tags) ||
        (reference.kind === "stash" && !visibility.stashes),
    )
  );
}

export function selectCommits(
  current: { ids: string[]; anchor: string } | null,
  id: string,
  order: string[],
  toggle: boolean,
  range: boolean,
) {
  if (range && current && order.includes(current.anchor) && order.includes(id)) {
    const start = order.indexOf(current.anchor),
      end = order.indexOf(id);
    const ids = order.slice(Math.min(start, end), Math.max(start, end) + 1);
    return { ids: toggle ? [...new Set([...current.ids, ...ids])] : ids, anchor: current.anchor };
  }
  if (toggle && current) {
    const ids = current.ids.includes(id)
      ? current.ids.filter((value) => value !== id)
      : [...current.ids, id];
    return { ids: ids.length ? ids : [id], anchor: id };
  }
  return { ids: [id], anchor: id };
}

export function firstParentIds(nodes: GraphNode[], tip: string | null): Set<string> {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const ids = new Set<string>();
  let id = tip;
  while (id && byId.has(id) && !ids.has(id)) {
    ids.add(id);
    id = byId.get(id)!.parents[0] ?? null;
  }
  return ids;
}

// A merge can fast-forward when the current HEAD is an ancestor of the source tip (within the loaded history).
export function canFastForward(
  nodes: GraphNode[],
  head: string | null | undefined,
  source: string,
): boolean {
  if (!head || head === source) return false;
  const parents = new Map(nodes.map((node) => [node.id, node.parents]));
  const seen = new Set<string>(),
    stack = [source];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === head) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(parents.get(id) ?? []));
  }
  return false;
}
