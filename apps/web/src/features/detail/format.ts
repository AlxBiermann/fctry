import type { Area, TaskStatus } from "@fctry/core";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago `from` was, as the age in `Paused 2 h ago`: `3 min`, `2 h`, `4 d`. */
export function ageOf(from: string, now: number): string {
  const ms = Math.max(0, now - Date.parse(from));
  if (ms < MINUTE) return "less than a minute";
  if (ms < HOUR) return `${String(Math.floor(ms / MINUTE))} min`;
  if (ms < 2 * DAY) return `${String(Math.floor(ms / HOUR))} h`;
  return `${String(Math.floor(ms / DAY))} d`;
}

const DATE_TIME = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** A timestamp for a reader: `9 Dec 2026, 14:05` in the browser's time zone. */
export function dateTime(ts: string): string {
  return DATE_TIME.format(new Date(ts));
}

const AREA_TITLES: Readonly<Record<Area, string>> = {
  review: "Review",
  refine: "Refine",
  build: "Build",
  maintain: "Maintain",
};

export function areaTitle(area: Area): string {
  return AREA_TITLES[area];
}

const STATUS_WORDS: Readonly<Record<TaskStatus, string>> = {
  active: "active",
  paused: "paused",
  needs_human: "needs a human",
  done: "done",
  cancelled: "cancelled",
};

export function statusWord(status: TaskStatus): string {
  return STATUS_WORDS[status];
}

/** The last path segment, e.g. the file name of `artifacts/B-14/<sha>.png`. */
export function baseName(path: string): string {
  const at = path.lastIndexOf("/");
  return at === -1 ? path : path.slice(at + 1);
}

/**
 * The URL a daemon-relative file is served at: `artifacts/<taskId>/<file>` becomes
 * `/api/artifacts/<taskId>/<file>`, `transcripts/<taskId>/<file>` likewise.
 */
export function apiFileUrl(
  root: "artifacts" | "transcripts",
  taskId: string,
  path: string,
): string {
  return `/api/${root}/${encodeURIComponent(taskId)}/${encodeURIComponent(baseName(path))}`;
}
