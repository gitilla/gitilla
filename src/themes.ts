// Every palette follows its upstream definition (see docs/themes.md). `lanes` are the seven
// branch colors of the graph; themes without them use accent, purple, blue, yellow, red, cyan, green.
export const themes = [
  {
    id: "gitilla",
    name: "Gitilla",
    mode: "dark",
    bg: "#1c1c1e",
    panel: "#232325",
    raised: "#2c2c2f",
    border: "#38383b",
    text: "#ececec",
    muted: "#98989d",
    accent: "#0a84ff",
    systemAccent: true,
    purple: "#b28cf0",
    blue: "#5aa9e6",
    red: "#ff6961",
    green: "#63c97b",
    yellow: "#ffb340",
    cyan: "#5ac8d8",
    orange: "#ff9f55",
    lanes: ["#e9a23b", "#57c3a4", "#b28cf0", "#ec6e6a", "#8db84a", "#5aa9e6", "#d97bb5"],
  },
  {
    id: "github-dark",
    name: "GitHub Dark",
    mode: "dark",
    bg: "#0d1117",
    panel: "#151b23",
    raised: "#212830",
    border: "#3d444d",
    text: "#f0f6fc",
    muted: "#9198a1",
    accent: "#4493f8",
    purple: "#d2a8ff",
    blue: "#79c0ff",
    red: "#ff7b72",
    green: "#7ee787",
    yellow: "#e3b341",
    cyan: "#56d4dd",
    orange: "#ffa657",
  },
  {
    id: "github-light",
    name: "GitHub Light",
    mode: "light",
    bg: "#ffffff",
    panel: "#f6f8fa",
    raised: "#eff2f5",
    border: "#d1d9e0",
    text: "#1f2328",
    muted: "#59636e",
    accent: "#0969da",
    purple: "#8250df",
    blue: "#0550ae",
    red: "#cf222e",
    green: "#116329",
    yellow: "#9a6700",
    cyan: "#1b7c83",
    orange: "#953800",
  },
  // The Dracula spec has no secondary text color: Comment (#6272a4) is too faint for labels, so muted sits halfway to Foreground.
  {
    id: "dracula",
    name: "Dracula",
    mode: "dark",
    bg: "#282a36",
    panel: "#21222c",
    raised: "#343746",
    border: "#44475a",
    text: "#f8f8f2",
    muted: "#adb5cb",
    accent: "#bd93f9",
    purple: "#bd93f9",
    blue: "#8be9fd",
    red: "#ff5555",
    green: "#50fa7b",
    yellow: "#f1fa8c",
    cyan: "#8be9fd",
    orange: "#ffb86c",
    lanes: ["#bd93f9", "#ff79c6", "#8be9fd", "#f1fa8c", "#ff5555", "#ffb86c", "#50fa7b"],
  },
  // Nord: plain text is nord6; nord4 is the dimmer Snow Storm shade, used for secondary text (nord3 is too dark for labels).
  {
    id: "nord",
    name: "Nord",
    mode: "dark",
    bg: "#2e3440",
    panel: "#3b4252",
    raised: "#434c5e",
    border: "#4c566a",
    text: "#eceff4",
    muted: "#d8dee9",
    accent: "#88c0d0",
    purple: "#b48ead",
    blue: "#81a1c1",
    red: "#bf616a",
    green: "#a3be8c",
    yellow: "#ebcb8b",
    cyan: "#8fbcbb",
    orange: "#d08770",
  },
  // Catppuccin: base, mantle, surface0, surface1, text, subtext0 (subtext1 in Latte for contrast), mauve accent.
  {
    id: "catppuccin-latte",
    name: "Catppuccin Latte",
    mode: "light",
    bg: "#eff1f5",
    panel: "#e6e9ef",
    raised: "#ccd0da",
    border: "#bcc0cc",
    text: "#4c4f69",
    muted: "#5c5f77",
    accent: "#8839ef",
    purple: "#8839ef",
    blue: "#1e66f5",
    red: "#d20f39",
    green: "#40a02b",
    yellow: "#df8e1d",
    cyan: "#179299",
    orange: "#fe640b",
    lanes: ["#8839ef", "#ea76cb", "#1e66f5", "#df8e1d", "#d20f39", "#179299", "#40a02b"],
  },
  {
    id: "catppuccin-frappe",
    name: "Catppuccin Frappé",
    mode: "dark",
    bg: "#303446",
    panel: "#292c3c",
    raised: "#414559",
    border: "#51576d",
    text: "#c6d0f5",
    muted: "#a5adce",
    accent: "#ca9ee6",
    purple: "#ca9ee6",
    blue: "#8caaee",
    red: "#e78284",
    green: "#a6d189",
    yellow: "#e5c890",
    cyan: "#81c8be",
    orange: "#ef9f76",
    lanes: ["#ca9ee6", "#f4b8e4", "#8caaee", "#e5c890", "#e78284", "#81c8be", "#a6d189"],
  },
  {
    id: "catppuccin-macchiato",
    name: "Catppuccin Macchiato",
    mode: "dark",
    bg: "#24273a",
    panel: "#1e2030",
    raised: "#363a4f",
    border: "#494d64",
    text: "#cad3f5",
    muted: "#a5adcb",
    accent: "#c6a0f6",
    purple: "#c6a0f6",
    blue: "#8aadf4",
    red: "#ed8796",
    green: "#a6da95",
    yellow: "#eed49f",
    cyan: "#8bd5ca",
    orange: "#f5a97f",
    lanes: ["#c6a0f6", "#f5bde6", "#8aadf4", "#eed49f", "#ed8796", "#8bd5ca", "#a6da95"],
  },
  {
    id: "catppuccin-mocha",
    name: "Catppuccin Mocha",
    mode: "dark",
    bg: "#1e1e2e",
    panel: "#181825",
    raised: "#313244",
    border: "#45475a",
    text: "#cdd6f4",
    muted: "#a6adc8",
    accent: "#cba6f7",
    purple: "#cba6f7",
    blue: "#89b4fa",
    red: "#f38ba8",
    green: "#a6e3a1",
    yellow: "#f9e2af",
    cyan: "#94e2d5",
    orange: "#fab387",
    lanes: ["#cba6f7", "#f5c2e7", "#89b4fa", "#f9e2af", "#f38ba8", "#94e2d5", "#a6e3a1"],
  },
  // Gruvbox has no accent of its own: blue keeps selection apart from warnings. Light uses the faded colors and fg3 for contrast.
  {
    id: "gruvbox-dark",
    name: "Gruvbox Dark",
    mode: "dark",
    bg: "#282828",
    panel: "#1d2021",
    raised: "#3c3836",
    border: "#504945",
    text: "#ebdbb2",
    muted: "#a89984",
    accent: "#83a598",
    purple: "#d3869b",
    blue: "#83a598",
    red: "#fb4934",
    green: "#b8bb26",
    yellow: "#fabd2f",
    cyan: "#8ec07c",
    orange: "#fe8019",
    lanes: ["#83a598", "#d3869b", "#8ec07c", "#fabd2f", "#fb4934", "#fe8019", "#b8bb26"],
  },
  {
    id: "gruvbox-light",
    name: "Gruvbox Light",
    mode: "light",
    bg: "#fbf1c7",
    panel: "#ebdbb2",
    raised: "#d5c4a1",
    border: "#bdae93",
    text: "#3c3836",
    muted: "#665c54",
    accent: "#076678",
    purple: "#8f3f71",
    blue: "#076678",
    red: "#9d0006",
    green: "#79740e",
    yellow: "#b57614",
    cyan: "#427b58",
    orange: "#af3a03",
    lanes: ["#076678", "#8f3f71", "#427b58", "#b57614", "#9d0006", "#af3a03", "#79740e"],
  },
  {
    id: "tokyo-night",
    name: "Tokyo Night",
    mode: "dark",
    bg: "#1a1b26",
    panel: "#16161e",
    raised: "#292e42",
    border: "#414868",
    text: "#c0caf5",
    muted: "#a9b1d6",
    accent: "#7aa2f7",
    purple: "#bb9af7",
    blue: "#7aa2f7",
    red: "#f7768e",
    green: "#9ece6a",
    yellow: "#e0af68",
    cyan: "#7dcfff",
    orange: "#ff9e64",
    lanes: ["#7aa2f7", "#bb9af7", "#ff9e64", "#e0af68", "#f7768e", "#7dcfff", "#9ece6a"],
  },
] as const;
export type Theme = (typeof themes)[number];
/** The seven branch colors of a theme's graph. */
export function themeLanes(theme: Theme): readonly string[] {
  return "lanes" in theme
    ? theme.lanes
    : [theme.accent, theme.purple, theme.blue, theme.yellow, theme.red, theme.cyan, theme.green];
}
export type ThemeId = (typeof themes)[number]["id"];
/** "system" follows the OS appearance: GitHub Light or Gitilla. */
export type ThemePreference = ThemeId | "system";
export const systemDarkQuery = "(prefers-color-scheme: dark)";
export function resolveTheme(value: string | null): ThemePreference {
  if (value === "system") return value;
  return themes.find((theme) => theme.id === value)?.id ?? "gitilla";
}
export function savedTheme(): ThemePreference {
  try {
    return resolveTheme(localStorage.getItem("gitilla.theme"));
  } catch {
    return "gitilla";
  }
}
export function applyTheme(preference: ThemePreference) {
  const id =
    preference !== "system"
      ? preference
      : typeof matchMedia === "function" && !matchMedia(systemDarkQuery).matches
        ? "github-light"
        : "gitilla";
  const theme = themes.find((theme) => theme.id === id)!;
  document.documentElement.dataset.theme = theme.id;
  document.documentElement.style.colorScheme = theme.mode;
  for (const [key, value] of Object.entries(theme)) {
    if (!["id", "name", "mode", "systemAccent", "lanes"].includes(key))
      document.documentElement.style.setProperty(
        `--${key}`,
        key === "accent" && "systemAccent" in theme ? systemAccent(String(value)) : String(value),
      );
  }
  document.documentElement.style.setProperty(
    "--on-accent",
    theme.mode === "light" ? "#ffffff" : theme.bg,
  );
  themeLanes(theme).forEach((color, index) => {
    document.documentElement.style.setProperty(`--lane-${index}`, color);
    document.documentElement.style.setProperty(
      `--on-lane-${index}`,
      onLaneInk(color, theme.bg, theme.text),
    );
  });
}
/** Text color for a label filled with a lane color: the theme's background or text when either reaches WCAG AA (4.5:1), else black or white. */
export function onLaneInk(lane: string, bg: string, text: string) {
  const [best] = [bg, text].sort((a, b) => contrastRatio(lane, b) - contrastRatio(lane, a));
  if (contrastRatio(lane, best) >= 4.5) return best;
  return contrastRatio(lane, "#000000") >= contrastRatio(lane, "#ffffff") ? "#000000" : "#ffffff";
}
/** The ink variable that pairs with a lane variable: var(--lane-3) gives var(--on-lane-3). */
export function onLaneVar(lane: string) {
  const index = /^var\(--lane-(\d+)\)$/.exec(lane)?.[1];
  return index === undefined ? undefined : `var(--on-lane-${index})`;
}
/** WCAG 2 contrast ratio between two #rrggbb colors. */
export function contrastRatio(first: string, second: string) {
  const [light, dark] = [relativeLuminance(first), relativeLuminance(second)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}
function relativeLuminance(hex: string) {
  const [r, g, b] = [1, 3, 5]
    .map((start) => parseInt(hex.slice(start, start + 2), 16) / 255)
    .map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** The accent picked in the OS settings (macOS WebKit, then CSS Color 4), else the theme's own fallback. */
function systemAccent(fallback: string) {
  if (typeof CSS === "undefined" || typeof CSS.supports !== "function") return fallback;
  return (
    ["-apple-system-control-accent", "AccentColor"].find((color) => CSS.supports("color", color)) ??
    fallback
  );
}
