/** Joins class names, skipping the empty ones (CSS module lookups are `string | undefined`). */
export function cx(...names: readonly (string | false | null | undefined)[]): string {
  return names.filter((name): name is string => typeof name === "string" && name !== "").join(" ");
}
