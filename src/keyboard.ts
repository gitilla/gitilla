// Shortcut labels follow the platform in use: ⌘ ⌃ ⌥ on macOS, Ctrl and Alt on Windows and Linux.
export const isMac =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const modifierKey = isMac ? "⌘" : "Ctrl";
export const controlKey = isMac ? "⌃" : "Ctrl";
export const altKey = isMac ? "⌥" : "Alt";
export function ignoresShortcuts(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    !!target.closest(
      'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"], dialog[open]',
    )
  );
}
export function nextItemIndex(current: number, count: number, backwards: boolean): number {
  if (count <= 0) return -1;
  if (current < 0) return 0;
  return Math.max(0, Math.min(count - 1, current + (backwards ? -1 : 1)));
}
