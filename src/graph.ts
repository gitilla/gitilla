export type GraphNode = { id: string; parents: string[] };
export type GraphRow = { lane: number; color: number; incoming: boolean; parents: { lane: number; via: number; color: number }[] };

// Le corsie restano ferme tra righe: una convergenza libera la corsia senza spostare le altre.
export function layoutGraph(nodes: GraphNode[]): { rows: GraphRow[]; lanes: number } {
  const active: ({ id: string; color: number } | null)[] = [];
  const rows: GraphRow[] = [];
  let nextColor = 0;
  let lanes = 1;
  const allocate = (id: string, color: number) => {
    let lane = active.indexOf(null);
    if (lane < 0) lane = active.length;
    active[lane] = { id, color };
    return lane;
  };

  for (const node of nodes) {
    let lane = active.findIndex((item) => item?.id === node.id);
    const incoming = lane >= 0;
    if (lane < 0) lane = allocate(node.id, nextColor++);
    const color = active[lane]!.color;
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
  rows.forEach((row, index) => row.parents.forEach((parent, parentIndex) => {
    const target = positions.get(nodes[index].parents[parentIndex]);
    if (target !== undefined) parent.lane = rows[target].lane;
  }));
  return { rows, lanes };
}

export function graphEdgePath(start: { x: number; y: number }, viaX: number, end: { x: number; y: number }, bend: number): string {
  let path = `M ${start.x} ${start.y}`;
  if (start.x !== viaX) path += ` C ${start.x} ${start.y + bend / 2}, ${viaX} ${start.y + bend / 2}, ${viaX} ${start.y + bend}`;
  if (viaX !== end.x) return `${path} V ${end.y - bend} C ${viaX} ${end.y - bend / 2}, ${end.x} ${end.y - bend / 2}, ${end.x} ${end.y}`;
  return `${path} V ${end.y}`;
}

export type GraphVisibility = { tags: boolean; stashes: boolean; hiddenBranches?: string[] };
export function readGraphVisibility(raw: string | null): GraphVisibility {
  try {
    const saved = JSON.parse(raw ?? "null");
    return { tags: saved?.tags !== false, stashes: saved?.stashes !== false, ...(Array.isArray(saved?.hiddenBranches) ? { hiddenBranches: [...new Set<string>(saved.hiddenBranches.filter((key: unknown) => typeof key === "string" && /^(local|remote):.+/.test(key)))] } : {}) };
  } catch { return { tags: true, stashes: true }; }
}

export function isHiddenGraphSelection(selected: string | null, refs: { target: string; kind: string }[], visibility: GraphVisibility): boolean {
  const targets = refs.filter((reference) => reference.target === selected);
  return targets.length > 0 && targets.every((reference) => (reference.kind === "tag" && !visibility.tags) || (reference.kind === "stash" && !visibility.stashes));
}

export function selectCommits(current: { ids: string[]; anchor: string } | null, id: string, order: string[], toggle: boolean, range: boolean) {
  if (range && current && order.includes(current.anchor) && order.includes(id)) {
    const start = order.indexOf(current.anchor), end = order.indexOf(id);
    const ids = order.slice(Math.min(start, end), Math.max(start, end) + 1);
    return { ids: toggle ? [...new Set([...current.ids, ...ids])] : ids, anchor: current.anchor };
  }
  if (toggle && current) {
    const ids = current.ids.includes(id) ? current.ids.filter((value) => value !== id) : [...current.ids, id];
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
