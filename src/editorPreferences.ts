// How code reads in the diff, file, editor and conflict views. Applied as CSS custom properties on the root.
export const codeFonts = [
  "JetBrains Mono",
  "SF Mono",
  "Menlo",
  "Monaco",
  "Fira Code",
  "Cascadia Code",
  "Source Code Pro",
  "Consolas",
  "system",
] as const;
export type CodeFont = (typeof codeFonts)[number];
export const codeFontSizes = [10, 11, 12, 13, 14, 15, 16, 18, 20] as const;
export const tabWidths = [2, 4, 8] as const;

export type EditorPreferences = {
  syntaxHighlighting: boolean;
  lineNumbers: boolean;
  fontFamily: CodeFont;
  fontSize: number;
  tabWidth: number;
  splitConnectors: boolean;
  wordWrap: boolean;
};
export const defaultEditorPreferences: EditorPreferences = {
  syntaxHighlighting: true,
  lineNumbers: true,
  fontFamily: "JetBrains Mono",
  fontSize: 12,
  tabWidth: 4,
  splitConnectors: true,
  wordWrap: true,
};

export function readEditorPreferences(value: string | null): EditorPreferences {
  try {
    const saved = JSON.parse(value ?? "null");
    const pick = <T>(options: readonly T[], candidate: unknown, fallback: T) =>
      options.includes(candidate as T) ? (candidate as T) : fallback;
    return {
      syntaxHighlighting:
        typeof saved?.syntaxHighlighting === "boolean" ? saved.syntaxHighlighting : true,
      lineNumbers: typeof saved?.lineNumbers === "boolean" ? saved.lineNumbers : true,
      fontFamily: pick(codeFonts, saved?.fontFamily, defaultEditorPreferences.fontFamily),
      fontSize: pick(codeFontSizes, saved?.fontSize, defaultEditorPreferences.fontSize),
      tabWidth: pick(tabWidths, saved?.tabWidth, defaultEditorPreferences.tabWidth),
      splitConnectors: saved?.splitConnectors !== false,
      wordWrap:
        typeof saved?.wordWrap === "boolean" ? saved.wordWrap : defaultEditorPreferences.wordWrap,
    };
  } catch {
    return defaultEditorPreferences;
  }
}

export function stepCodeFontSize(current: number, direction: 1 | -1): number {
  const index = codeFontSizes.indexOf(current as (typeof codeFontSizes)[number]);
  const start = index < 0 ? codeFontSizes.indexOf(12) : index;
  return codeFontSizes[Math.max(0, Math.min(codeFontSizes.length - 1, start + direction))];
}

// The chosen font goes first; the monospace stack still covers fonts that aren't installed.
export function codeFontStack(font: CodeFont): string {
  const fallback = `ui-monospace, "SF Mono", Menlo, monospace`;
  return font === "system" ? fallback : `"${font}", ${fallback}`;
}

export function codeStyleProperties(preferences: EditorPreferences): Record<string, string> {
  return {
    "--code-font": codeFontStack(preferences.fontFamily),
    "--code-size": `${preferences.fontSize}px`,
    "--code-tab": String(preferences.tabWidth),
    "--code-wrap": preferences.wordWrap ? "pre-wrap" : "pre",
  };
}
