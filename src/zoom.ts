// App zoom, like browser zoom: the whole interface scales, the layout reflows to the new width.
export const zoomLevels = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const;
export const defaultZoom = 1;

export function readZoom(value: string | null): number {
  const zoom = Number(value);
  return value !== null && zoomLevels.includes(zoom as (typeof zoomLevels)[number])
    ? zoom
    : defaultZoom;
}

export function stepZoom(current: number, direction: 1 | -1): number {
  if (direction > 0)
    return zoomLevels.find((level) => level > current + 0.001) ?? zoomLevels[zoomLevels.length - 1];
  return [...zoomLevels].reverse().find((level) => level < current - 0.001) ?? zoomLevels[0];
}

let appliedZoom = defaultZoom;
export function setAppliedZoom(zoom: number) {
  appliedZoom = zoom;
}
// Native menus are placed in window coordinates, while the zoomed page reports CSS pixels.
export function toWindowPoint(x: number, y: number): [number, number] {
  return [x * appliedZoom, y * appliedZoom];
}

// Cmd/Ctrl + "+" (also "=" and the keypad), Cmd/Ctrl + "-", Cmd/Ctrl + "0". Works in text fields too, like a browser.
export function zoomShortcut(
  event: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey">,
  mac: boolean,
): 1 | -1 | 0 | null {
  if (event.altKey || (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey))
    return null;
  if (event.key === "+" || event.key === "=" || event.code === "NumpadAdd") return 1;
  if (event.key === "-" || event.key === "_" || event.code === "NumpadSubtract") return -1;
  if (event.key === "0" || event.code === "Numpad0") return 0;
  return null;
}
