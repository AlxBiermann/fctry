/** Text output of a command without its own formatter. */

type JsonObject = Record<string, unknown>;

/** A JSON object (the daemon's results are JSON, so this is the only shape check needed). */
function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isScalar = (value: unknown): boolean =>
  value === null || value === undefined || typeof value !== "object";

/** A JSON value on one line; strings as they are, null as an empty cell. */
function inline(value: unknown): string {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
}

function table(rows: readonly JsonObject[]): string {
  const columns: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) if (!columns.includes(key)) columns.push(key);
  }
  const shown = columns.filter((column) => rows.every((row) => isScalar(row[column])));
  if (shown.length === 0) return rows.map((row) => JSON.stringify(row)).join("\n");
  const cells = [shown, ...rows.map((row) => shown.map((column) => inline(row[column])))];
  const widths = shown.map((_, index) =>
    Math.max(...cells.map((line) => (line[index] ?? "").length)),
  );
  return cells
    .map((line) =>
      line
        .map((cell, index) => cell.padEnd(widths[index] ?? 0))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}

/**
 * A table for an array of objects (scalar columns only), key and value lines for an object,
 * one line per item for other arrays, the value itself otherwise.
 */
export function formatText(value: unknown): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return "None.";
    return value.every(isJsonObject) ? table(value) : value.map(inline).join("\n");
  }
  if (isJsonObject(value)) {
    const keys = Object.keys(value);
    const width = Math.max(0, ...keys.map((key) => key.length));
    return keys.map((key) => `${key.padEnd(width)}  ${inline(value[key])}`.trimEnd()).join("\n");
  }
  return inline(value);
}
