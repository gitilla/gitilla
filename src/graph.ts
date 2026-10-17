export type GraphNode = { id: string; parents: string[] };
export type GraphRow = { lane: number; color: number; incoming: boolean; parents: { lane: number; color: number }[] };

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
    active[lane] = null;
    node.parents.forEach((id, index) => {
      let parentLane = active.findIndex((item) => item?.id === id);
      if (parentLane < 0) {
        const parentColor = index === 0 ? color : nextColor++;
        if (index === 0) {
          parentLane = lane;
          active[parentLane] = { id, color: parentColor };
        } else {
          parentLane = allocate(id, parentColor);
        }
      }
      parents.push({ lane: parentLane, color: active[parentLane]!.color });
    });
    lanes = Math.max(lanes, lane + 1, active.length);
    rows.push({ lane, color, incoming, parents });
    while (active.length && active[active.length - 1] === null) active.pop();
  }
  return { rows, lanes };
}
