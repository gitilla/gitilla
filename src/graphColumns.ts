export const graphColumns = [
  { id: "graph", label: "graph.column.graph", width: 112, min: 48 },
  { id: "refs", label: "graph.column.branchTagLabel", width: 200, min: 120 },
  { id: "commit", label: "common.commit", width: 360, min: 180 },
  { id: "author", label: "graph.column.authorLabel", width: 130, min: 70 },
  { id: "sha", label: "SHA", width: 90, min: 65 },
  { id: "date", label: "graph.column.when", width: 100, min: 70 },
] as const;
export type GraphColumnId = (typeof graphColumns)[number]["id"];
export type GraphColumns = Record<
  GraphColumnId,
  { width: number; visible: boolean; manual?: boolean }
>;
export function columnWidth(id: GraphColumnId, width: number) {
  return Math.max(graphColumns.find((column) => column.id === id)!.min, Math.min(1600, width));
}
export function readGraphColumns(raw: string | null): GraphColumns {
  let saved: Partial<GraphColumns> | null = null;
  try {
    saved = JSON.parse(raw ?? "null");
  } catch {
    /* Use defaults for invalid saved preferences. */
  }
  return Object.fromEntries(
    graphColumns.map((column) => {
      const value = saved?.[column.id];
      return [
        column.id,
        {
          ...(value?.manual === true ? { manual: true } : {}),
          width:
            typeof value?.width === "number" && Number.isFinite(value.width)
              ? columnWidth(column.id, value.width)
              : column.width,
          visible: column.id === "commit" || value?.visible !== false,
        },
      ];
    }),
  ) as GraphColumns;
}

/** Width of the Author column when only the avatar is left. */
export const compactAuthorWidth = 34;
export type FittedColumns = {
  widths: Partial<Record<GraphColumnId, number>>;
  squeezed: GraphColumnId[];
  compactAuthor: boolean;
  compactDate: boolean;
};

/**
 * Fits the visible columns into the graph panel. Commit takes any spare room; when room runs out the columns give way
 * in a fixed order: Commit and Branch/Tag shrink, SHA hides, Author keeps only the avatar, Graph drops unused lane space,
 * the date gets shorter, then Commit and Branch/Tag shrink further. Past that the table scrolls.
 * `reserved` is the header-only end column, `graphNeeded` the width the lanes actually use.
 */
export function fitGraphColumns(
  ids: GraphColumnId[],
  columns: GraphColumns,
  available: number,
  reserved: number,
  graphNeeded: number,
): FittedColumns {
  const widths: Partial<Record<GraphColumnId, number>> = Object.fromEntries(
    ids.map((id) => [id, columns[id].width]),
  );
  const fitted: FittedColumns = { widths, squeezed: [], compactAuthor: false, compactDate: false };
  // Not measured yet (first render, server rendering): keep the saved widths.
  if (available <= 0) return fitted;
  let over = ids.reduce((total, id) => total + widths[id]!, reserved) - available;
  const shrink = (id: GraphColumnId, floor: number) => {
    const width = widths[id];
    if (columns[id].manual || over <= 0 || width === undefined || width <= floor) return;
    const step = Math.min(over, width - floor);
    widths[id] = width - step;
    over -= step;
  };
  shrink("commit", 240);
  shrink("refs", 120);
  if (over > 0 && !columns.sha.manual && widths.sha !== undefined) {
    over -= widths.sha;
    delete widths.sha;
    fitted.squeezed.push("sha");
  }
  if (
    over > 0 &&
    !columns.author.manual &&
    widths.author !== undefined &&
    widths.author > compactAuthorWidth
  ) {
    over -= widths.author - compactAuthorWidth;
    widths.author = compactAuthorWidth;
    fitted.compactAuthor = true;
  }
  shrink("graph", Math.max(graphColumns[0].min, graphNeeded));
  if (over > 0 && !columns.date.manual && widths.date !== undefined) {
    fitted.compactDate = true;
    shrink("date", 56);
  }
  shrink("commit", 140);
  shrink("refs", 80);
  // Keep manually sized columns stable, even if the table has to scroll.
  if (over < 0 && !columns.commit.manual) widths.commit = widths.commit! - over;
  return fitted;
}

export function columnMenuItems(
  columns: GraphColumns,
  translate: (label: string) => string,
  onToggle: (id: GraphColumnId) => void,
  onReset: () => void,
  squeezed: GraphColumnId[] = [],
) {
  return [
    ...graphColumns.map((column) => ({
      id: `column-${column.id}`,
      text: squeezed.includes(column.id)
        ? `${translate(column.label)} (${translate("graph.column.squeezed")})`
        : translate(column.label),
      checked: columns[column.id].visible,
      enabled: column.id !== "commit",
      action: () => {
        if (column.id !== "commit") onToggle(column.id);
      },
    })),
    { item: "Separator" as const },
    { id: "reset-columns", text: translate("graph.column.reset"), action: onReset },
  ];
}

export function readGraphColumnOrder(raw: string | null): GraphColumnId[] {
  let saved: unknown;
  try {
    saved = JSON.parse(raw ?? "null");
  } catch {
    /* Use the default column order. */
  }
  const known = graphColumns.map((column) => column.id);
  const order = Array.isArray(saved)
    ? saved.filter((id): id is GraphColumnId => known.includes(id))
    : [];
  return [...new Set([...order, ...known])];
}

export function reorderGraphColumns(
  order: GraphColumnId[],
  source: GraphColumnId,
  target: GraphColumnId,
  after: boolean,
): GraphColumnId[] {
  if (source === target || !order.includes(source) || !order.includes(target)) return order;
  const next = order.filter((id) => id !== source);
  next.splice(next.indexOf(target) + (after ? 1 : 0), 0, source);
  return next;
}
