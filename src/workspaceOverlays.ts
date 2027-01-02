export type WorkspaceOverlay = "pipelines" | "issues" | "pullRequests" | "workflows";

export type OverlayState = {
  active: WorkspaceOverlay | null;
  visited: ReadonlySet<WorkspaceOverlay>;
};

type OverlayAction =
  | { type: "toggle" | "open"; panel: WorkspaceOverlay }
  | { type: "hide"; panel?: WorkspaceOverlay }
  | { type: "selectCommit" }
  | { type: "preload" };

export const initialOverlayState: OverlayState = { active: null, visited: new Set() };

export function reduceOverlays(state: OverlayState, action: OverlayAction): OverlayState {
  switch (action.type) {
    case "preload":
      return { ...state, visited: new Set(["pipelines", "issues", "pullRequests", "workflows"]) };
    case "selectCommit":
      return !state.active || state.active === "workflows" ? state : { ...state, active: null };
    case "hide":
      if (!state.active || (action.panel && action.panel !== state.active)) return state;
      return { ...state, active: null };
    case "toggle":
    case "open":
      if (action.type === "open" && state.active === action.panel) return state;
      return {
        active: action.type === "toggle" && state.active === action.panel ? null : action.panel,
        visited: state.visited.has(action.panel)
          ? state.visited
          : new Set(state.visited).add(action.panel),
      };
  }
}
