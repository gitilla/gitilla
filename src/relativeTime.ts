const units: [Intl.RelativeTimeFormatUnit, number][] = [
  ["minute", 60],
  ["hour", 3600],
  ["day", 86400],
];

// Building Intl formatters is far slower than using them, and the graph formats a date for every row.
const formatters = new Map<string, Intl.RelativeTimeFormat | Intl.DateTimeFormat>();
function relativeFormat(
  locale: string,
  style: Intl.RelativeTimeFormatStyle,
): Intl.RelativeTimeFormat {
  const key = `relative:${locale}:${style}`;
  let format = formatters.get(key) as Intl.RelativeTimeFormat | undefined;
  if (!format)
    formatters.set(key, (format = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style })));
  return format;
}
function dateFormat(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `date:${locale}:${JSON.stringify(options)}`;
  let format = formatters.get(key) as Intl.DateTimeFormat | undefined;
  if (!format) formatters.set(key, (format = new Intl.DateTimeFormat(locale, options)));
  return format;
}

/** "2 ore fa" for the last week, then a short date with the year when it differs. "narrow" gives "2 h fa" for tight columns. */
export function formatRelativeTime(
  timestamp: number,
  locale: string,
  now = Date.now(),
  style: Intl.RelativeTimeFormatStyle = "long",
): string {
  const seconds = Math.round((timestamp - now) / 1000);
  const format = relativeFormat(locale, style);
  if (Math.abs(seconds) < 60) return format.format(0, "second");
  if (Math.abs(seconds) < 7 * 86400) {
    const [unit, size] = [...units].reverse().find(([, size]) => Math.abs(seconds) >= size)!;
    return format.format(Math.round(seconds / size), unit);
  }
  const date = new Date(timestamp);
  return dateFormat(locale, {
    day: "numeric",
    month: "short",
    ...(date.getFullYear() !== new Date(now).getFullYear() ? { year: "numeric" } : {}),
  }).format(date);
}

export type TimePeriod = {
  key: string;
  label: string | null;
  unit?: "today" | "yesterday" | "week";
};
/** Groups commits for the graph's time separators: today, yesterday, the last 7 days, then calendar months. */
export function timePeriod(timestamp: number, locale: string, now = Date.now()): TimePeriod {
  const day = (value: number) => {
    const date = new Date(value);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  };
  const days = Math.round((day(now) - day(timestamp)) / 86400000);
  if (days <= 0) return { key: "today", label: null, unit: "today" };
  if (days === 1) return { key: "yesterday", label: null, unit: "yesterday" };
  if (days < 7) return { key: "week", label: null, unit: "week" };
  const date = new Date(timestamp);
  const month = dateFormat(locale, {
    month: "long",
    ...(date.getFullYear() !== new Date(now).getFullYear() ? { year: "numeric" } : {}),
  }).format(date);
  return {
    key: `${date.getFullYear()}-${date.getMonth()}`,
    label: month.charAt(0).toLocaleUpperCase(locale) + month.slice(1),
  };
}
