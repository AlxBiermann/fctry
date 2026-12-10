/** The sentence a path field shows when its value is not absolute. */
export const ABSOLUTE_PATH_PROBLEM = "Enter an absolute path, such as /Users/you/src/app.";

/**
 * The problem with a typed directory path, or null when it can be sent. The daemon resolves a
 * relative path against its own working directory, which the person at the UI does not know, so
 * only absolute paths are sent.
 */
export function pathProblem(path: string, empty: string): string | null {
  if (path === "") return empty;
  return path.startsWith("/") ? null : ABSOLUTE_PATH_PROBLEM;
}

/** A daemon message without the `path: ` field-name prefix it puts before a path problem. */
export function withoutPathPrefix(message: string): string {
  return message.replace(/^path: /, "");
}
