/** A plain figure with one decimal, `1.0` read as `1`: `1.25` is `1.3`. */
export function formatDecimal(value: number): string {
  return value.toFixed(1).replace(/\.0$/, "");
}

/** A ratio from 0 to 1 as a whole percentage: `0.31` is `31%`. */
export function formatPercent(ratio: number): string {
  return `${String(Math.round(ratio * 100))}%`;
}

/** A duration in hours in the unit that reads best: `40 min`, `2.5 h`, `16 h`, `3.2 d`. */
export function formatHours(hours: number): string {
  if (hours < 1) return `${String(Math.round(hours * 60))} min`;
  if (hours < 10) return `${formatDecimal(hours)} h`;
  if (hours < 48) return `${String(Math.round(hours))} h`;
  return `${formatDecimal(hours / 24)} d`;
}

const DAY = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

/** A calendar date (`2026-12-09`) as `9 Dec`. */
export function formatDay(date: string): string {
  return DAY.format(new Date(`${date}T00:00:00Z`));
}

const MOMENT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

/** A timestamp as local `9 Dec, 17:04`. */
export function formatMoment(timestamp: string): string {
  return MOMENT.format(new Date(timestamp));
}

/** A file size: `812 B`, `4.2 kB`, `1.3 MB`. */
export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${String(bytes)} B`;
  if (bytes < 1_000_000) return `${formatDecimal(bytes / 1000)} kB`;
  return `${formatDecimal(bytes / 1_000_000)} MB`;
}
