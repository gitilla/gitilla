export const graphColumns = [
  { id: "graph", label: "graph.column.graph", width: 112, min: 48 },
  { id: "refs", label: "graph.column.branchTagLabel", width: 200, min: 120 },
  { id: "commit", label: "common.commit", width: 360, min: 180 },
  { id: "author", label: "graph.column.authorLabel", width: 130, min: 70 },
  { id: "sha", label: "SHA", width: 90, min: 65 },
  { id: "date", label: "graph.column.when", width: 100, min: 70 },
] as const;
export type GraphColumnId = typeof graphColumns[number]["id"];
export type GraphColumns = Record<GraphColumnId, { width: number; visible: boolean }>;
export function columnWidth(id: GraphColumnId, width: number) {
  return Math.max(graphColumns.find((column) => column.id === id)!.min, Math.min(1600, width));
}
export function readGraphColumns(raw: string | null): GraphColumns {
  let saved: Partial<GraphColumns> | null = null;
  try { saved = JSON.parse(raw ?? "null"); } catch { /* Use defaults for invalid saved preferences. */ }
  return Object.fromEntries(graphColumns.map((column) => {
    const value = saved?.[column.id];
    return [column.id, { width: typeof value?.width === "number" && Number.isFinite(value.width) ? columnWidth(column.id, value.width) : column.width, visible: column.id === "commit" || value?.visible !== false }];
  })) as GraphColumns;
}

export function columnMenuItems(columns: GraphColumns, translate: (label: string) => string, onToggle: (id: GraphColumnId) => void, onReset: () => void) {
  return [
    ...graphColumns.map((column) => ({
      id: `column-${column.id}`, text: translate(column.label), checked: columns[column.id].visible, enabled: column.id !== "commit",
      action: () => { if (column.id !== "commit") onToggle(column.id); },
    })),
    { item: "Separator" as const },
    { id: "reset-columns", text: translate("graph.column.reset"), action: onReset },
  ];
}

export function readGraphColumnOrder(raw: string | null): GraphColumnId[] {
  let saved: unknown;
  try { saved = JSON.parse(raw ?? "null"); } catch { /* Use the default column order. */ }
  const known = graphColumns.map((column) => column.id);
  const order = Array.isArray(saved) ? saved.filter((id): id is GraphColumnId => known.includes(id)) : [];
  return [...new Set([...order, ...known])];
}

export function reorderGraphColumns(order: GraphColumnId[], source: GraphColumnId, target: GraphColumnId, after: boolean): GraphColumnId[] {
  if (source === target || !order.includes(source) || !order.includes(target)) return order;
  const next = order.filter((id) => id !== source);
  next.splice(next.indexOf(target) + (after ? 1 : 0), 0, source);
  return next;
}
