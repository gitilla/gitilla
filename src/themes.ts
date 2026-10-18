export const themes = [
  { id: "gitilla", name: "Gitilla", mode: "dark", bg: "#1c1c1e", panel: "#232325", raised: "#2c2c2f", border: "#38383b", text: "#ececec", muted: "#98989d", accent: "#0a84ff", systemAccent: true, purple: "#b28cf0", blue: "#5aa9e6", red: "#ff6961", green: "#63c97b", yellow: "#ffb340", cyan: "#5ac8d8", orange: "#ff9f55" },
  { id: "github-dark", name: "GitHub Dark", mode: "dark", bg: "#0d1117", panel: "#161b22", raised: "#21262d", border: "#30363d", text: "#e6edf3", muted: "#9198a1", accent: "#58a6ff", purple: "#d2a8ff", blue: "#79c0ff", red: "#ff7b72", green: "#7ee787", yellow: "#e3b341", cyan: "#76e3ea", orange: "#ffa657" },
  { id: "github-light", name: "GitHub Light", mode: "light", bg: "#ffffff", panel: "#f6f8fa", raised: "#eaeef2", border: "#d0d7de", text: "#1f2328", muted: "#59636e", accent: "#0969da", purple: "#8250df", blue: "#0550ae", red: "#cf222e", green: "#116329", yellow: "#7d4e00", cyan: "#1b7c83", orange: "#953800" },
  { id: "dracula", name: "Dracula", mode: "dark", bg: "#282a36", panel: "#21222c", raised: "#343746", border: "#44475a", text: "#f8f8f2", muted: "#a6accd", accent: "#bd93f9", purple: "#bd93f9", blue: "#8be9fd", red: "#ff5555", green: "#50fa7b", yellow: "#f1fa8c", cyan: "#8be9fd", orange: "#ffb86c" },
  { id: "nord", name: "Nord", mode: "dark", bg: "#2e3440", panel: "#3b4252", raised: "#434c5e", border: "#4c566a", text: "#eceff4", muted: "#b7c2d5", accent: "#88c0d0", purple: "#b48ead", blue: "#81a1c1", red: "#bf616a", green: "#a3be8c", yellow: "#ebcb8b", cyan: "#8fbcbb", orange: "#d08770" },
  { id: "catppuccin-mocha", name: "Catppuccin Mocha", mode: "dark", bg: "#1e1e2e", panel: "#181825", raised: "#313244", border: "#45475a", text: "#cdd6f4", muted: "#a6adc8", accent: "#cba6f7", purple: "#cba6f7", blue: "#89b4fa", red: "#f38ba8", green: "#a6e3a1", yellow: "#f9e2af", cyan: "#94e2d5", orange: "#fab387" },
  { id: "tokyo-night", name: "Tokyo Night", mode: "dark", bg: "#1a1b26", panel: "#16161e", raised: "#24283b", border: "#414868", text: "#c0caf5", muted: "#9aa5ce", accent: "#7aa2f7", purple: "#bb9af7", blue: "#7aa2f7", red: "#f7768e", green: "#9ece6a", yellow: "#e0af68", cyan: "#7dcfff", orange: "#ff9e64" },
] as const;
export type ThemeId = typeof themes[number]["id"];
/** "system" follows the OS appearance: GitHub Light or Gitilla. */
export type ThemePreference = ThemeId | "system";
export const systemDarkQuery = "(prefers-color-scheme: dark)";
export function resolveTheme(value: string | null): ThemePreference {
  if (value === "system") return value;
  return themes.find((theme) => theme.id === value)?.id ?? "gitilla";
}
export function savedTheme(): ThemePreference {
  try { return resolveTheme(localStorage.getItem("gitilla.theme")); }
  catch { return "gitilla"; }
}
export function applyTheme(preference: ThemePreference) {
  const id = preference !== "system" ? preference : typeof matchMedia === "function" && !matchMedia(systemDarkQuery).matches ? "github-light" : "gitilla";
  const theme = themes.find((theme) => theme.id === id)!;
  document.documentElement.dataset.theme = theme.id;
  document.documentElement.style.colorScheme = theme.mode;
  for (const [key, value] of Object.entries(theme)) {
    if (!["id", "name", "mode", "systemAccent"].includes(key)) document.documentElement.style.setProperty(`--${key}`, key === "accent" && "systemAccent" in theme ? systemAccent(String(value)) : String(value));
  }
  document.documentElement.style.setProperty("--on-accent", theme.mode === "light" ? "#ffffff" : theme.bg);
}
/** The accent picked in the OS settings (macOS WebKit, then CSS Color 4), else the theme's own fallback. */
function systemAccent(fallback: string) {
  if (typeof CSS === "undefined" || typeof CSS.supports !== "function") return fallback;
  return ["-apple-system-control-accent", "AccentColor"].find((color) => CSS.supports("color", color)) ?? fallback;
}
