import { useEffect } from "react";

export const PROJECT_STORAGE_KEY = "fctry.project";

/** The project chosen last, or null for `All projects` or when nothing was chosen. */
export function readStoredProject(): string | null {
  try {
    return localStorage.getItem(PROJECT_STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Remembers the chosen project across reloads; null forgets it (`All projects`). */
export function storeProject(project: string | null): void {
  try {
    if (project === null) localStorage.removeItem(PROJECT_STORAGE_KEY);
    else localStorage.setItem(PROJECT_STORAGE_KEY, project);
  } catch {
    // Storage can be unavailable (private mode); the search param still carries the choice.
  }
}

/**
 * An app path with the selected project as its `project` search param, so a link keeps the
 * filter: `withProject("/build", "aletha")` is `/build?project=aletha`. Without a project, and for
 * a path that already names one, the path stays as it is.
 */
export function withProject(href: string, project: string | null | undefined): string {
  if (project === null || project === undefined) return href;
  const [path = "", hash] = href.split("#", 2);
  const [pathname = "", query = ""] = path.split("?", 2);
  const params = new URLSearchParams(query);
  if (params.has("project")) return href;
  params.set("project", project);
  return `${pathname}?${params.toString()}${hash === undefined ? "" : `#${hash}`}`;
}

/**
 * Keeps the project filter across navigations and reloads. The search param is the source of
 * truth: a page that names a project stores it; a page opened without one gets the stored project
 * back through `restore` once `known`, the project ids, has loaded. A stored project that no
 * longer exists is forgotten instead. Choosing `All projects` must call `storeProject(null)` first.
 * Pass a stable `known` and `restore`; the check runs again whenever one of them changes.
 */
export function useRememberedProject(
  project: string | undefined,
  known: readonly string[] | undefined,
  restore: (project: string) => void,
): void {
  useEffect(() => {
    if (project !== undefined) {
      storeProject(project);
      return;
    }
    const stored = readStoredProject();
    if (stored === null || known === undefined) return;
    if (!known.includes(stored)) {
      storeProject(null);
      return;
    }
    restore(stored);
  }, [project, known, restore]);
}
