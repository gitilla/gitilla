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
