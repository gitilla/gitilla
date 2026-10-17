export const graphColumns = [
  { id: "graph", label: "Graph", width: 132, min: 70 },
  { id: "commit", label: "Commit", width: 360, min: 180 },
  { id: "author", label: "Author", width: 130, min: 70 },
  { id: "sha", label: "SHA", width: 90, min: 65 },
  { id: "date", label: "When", width: 100, min: 70 },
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
