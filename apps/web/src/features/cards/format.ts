const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** A duration as the UI says it: `41 min`, `3 h`, `4 d`. Under a minute counts as `1 min`. */
export function formatDuration(ms: number): string {
  const minutes = Math.max(1, Math.floor(ms / MINUTE));
  if (minutes < 60) return `${String(minutes)} min`;
  const hours = Math.floor(ms / HOUR);
  if (hours < 48) return `${String(hours)} h`;
  return `${String(Math.floor(hours / 24))} d`;
}

/** A duration given in hours (lead times), in the same words as {@link formatDuration}. */
export function formatHours(hours: number): string {
  return formatDuration(hours * HOUR);
}

/** The age of an ISO timestamp at `now`: `3 h`. */
export function ageOf(iso: string, now: number): string {
  return formatDuration(now - Date.parse(iso));
}

/** The first `max` characters of `text` on one line, with an ellipsis when cut. */
export function truncate(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max).trimEnd()}…`;
}

/** `1 proof criterion`, `3 proof criteria`. */
export function counted(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

/** A ratio as a whole percentage: `60%`. */
export function percent(ratio: number): string {
  return `${String(Math.round(ratio * 100))}%`;
}
