export const tourSteps = [
  "search",
  "layout",
  "staging",
  "conflicts",
  "undo",
  "issues",
  "workflows",
  "pipelines",
] as const;

export type TourStep = (typeof tourSteps)[number];

export type TourStepMeta = {
  icon: string;
  keys?: (mod: string) => string[];
  codeHint?: boolean;
};

export const tourStepMeta: Record<TourStep, TourStepMeta> = {
  search: { icon: "search", keys: (mod) => [mod, "F"], codeHint: true },
  layout: { icon: "panels-top-left" },
  staging: { icon: "split-connectors", keys: () => ["Shift"] },
  conflicts: { icon: "git-merge", keys: () => ["Alt", "↓"] },
  undo: { icon: "undo-2", keys: (mod) => [mod, "Z"] },
  issues: { icon: "circle-dot" },
  workflows: { icon: "zap" },
  pipelines: { icon: "bell" },
};

export function tourPosition(
  width: number,
  height: number,
  card: { width: number; height: number },
) {
  const gap = 16;
  const left = Math.max(gap, width - card.width - gap);
  const top = Math.max(gap, height - card.height - gap);
  return { left, top };
}
