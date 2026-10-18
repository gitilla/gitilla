const units: [Intl.RelativeTimeFormatUnit, number][] = [["minute", 60], ["hour", 3600], ["day", 86400]];

/** "2 ore fa" for the last week, then a short date with the year when it differs. */
export function formatRelativeTime(timestamp: number, locale: string, now = Date.now()): string {
  const seconds = Math.round((timestamp - now) / 1000);
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (Math.abs(seconds) < 60) return format.format(0, "second");
  if (Math.abs(seconds) < 7 * 86400) {
    const [unit, size] = [...units].reverse().find(([, size]) => Math.abs(seconds) >= size)!;
    return format.format(Math.round(seconds / size), unit);
  }
  const date = new Date(timestamp);
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", ...(date.getFullYear() !== new Date(now).getFullYear() ? { year: "numeric" } : {}) }).format(date);
}

export type TimePeriod = { key: string; label: string | null; unit?: "today" | "yesterday" | "week" };
/** Groups commits for the graph's time separators: today, yesterday, the last 7 days, then calendar months. */
export function timePeriod(timestamp: number, locale: string, now = Date.now()): TimePeriod {
  const day = (value: number) => { const date = new Date(value); return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime(); };
  const days = Math.round((day(now) - day(timestamp)) / 86400000);
  if (days <= 0) return { key: "today", label: null, unit: "today" };
  if (days === 1) return { key: "yesterday", label: null, unit: "yesterday" };
  if (days < 7) return { key: "week", label: null, unit: "week" };
  const date = new Date(timestamp);
  const month = new Intl.DateTimeFormat(locale, { month: "long", ...(date.getFullYear() !== new Date(now).getFullYear() ? { year: "numeric" } : {}) }).format(date);
  return { key: `${date.getFullYear()}-${date.getMonth()}`, label: month.charAt(0).toLocaleUpperCase(locale) + month.slice(1) };
}
