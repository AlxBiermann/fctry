const SECOND = 1000;
const MINUTE = 60 * SECOND;

/**
 * How long a check or step ran: `49 ms`, `1.2 s`, `59 s`, `1 min`, `1 min 5 s`, `20 min`,
 * `3 h`, `3 h 5 min`. A decimal only under 10 s, where it tells something; from an hour on the
 * seconds are left out.
 */
export function runDuration(ms: number): string {
  if (ms < SECOND) return `${String(Math.round(ms))} ms`;
  if (ms < 10 * SECOND) {
    const tenths = Math.round(ms / 100) / 10;
    if (tenths < 10) return `${String(tenths)} s`;
  }
  const seconds = Math.round(ms / SECOND);
  if (seconds < 60) return `${String(seconds)} s`;
  if (seconds < 3600) {
    const min = Math.floor(seconds / 60);
    const sec = seconds % 60;
    return sec === 0 ? `${String(min)} min` : `${String(min)} min ${String(sec)} s`;
  }
  const minutes = Math.round(ms / MINUTE);
  const h = Math.floor(minutes / 60);
  const min = minutes % 60;
  return min === 0 ? `${String(h)} h` : `${String(h)} h ${String(min)} min`;
}
