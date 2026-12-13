import { AREAS, type TaskStatus } from "@fctry/core";
import { withProject } from "../../lib/project.ts";
import { taskHref } from "../cards/index.ts";

/** One place the palette can go to: a page or a task. */
export interface PaletteItem {
  key: string;
  /** What the row says: the page title or the task title. */
  label: string;
  /** The task id, set in mono before the label. */
  id?: string;
  /** One quiet line: `Page`, or the task's project and state. */
  meta: string;
  href: string;
}

/** The fields of a `task.list` summary the palette reads. */
export interface PaletteTask {
  id: string;
  title: string;
  kind: string;
  project_id: string;
  status: TaskStatus;
}

export interface PalettePage {
  href: string;
  title: string;
}

/** Every page of the app in sidebar order; plugin views go before `Settings`. */
export function pagesOf(pluginViews: readonly PalettePage[]): PalettePage[] {
  return [
    { href: "/", title: "Home" },
    { href: "/agents", title: "Agents" },
    { href: "/review", title: "Review" },
    { href: "/refine", title: "Refine" },
    { href: "/build", title: "Build" },
    { href: "/maintain", title: "Maintain" },
    { href: "/stats", title: "Stats" },
    { href: "/corrections", title: "Corrections" },
    { href: "/plugins", title: "Plugins" },
    { href: "/projects", title: "Projects" },
    ...pluginViews,
    { href: "/settings", title: "Settings" },
    { href: "/settings/agents", title: "Agent settings" },
    { href: "/settings/notifications", title: "Notifications" },
    { href: "/settings/plugins", title: "Plugin settings" },
  ];
}

const STATUS_WORDS: Readonly<Record<TaskStatus, string>> = {
  active: "active",
  needs_human: "needs you",
  paused: "paused",
  done: "done",
  cancelled: "cancelled",
};

/**
 * The palette rows: pages first, then tasks newest first (`task.list` lists oldest first). Every
 * link keeps the selected project.
 */
export function paletteItems({
  pages,
  tasks,
  projectNames,
  project,
}: {
  pages: readonly PalettePage[];
  tasks: readonly PaletteTask[];
  /** Project name per id, for the task rows. */
  projectNames: Readonly<Record<string, string>>;
  /** The selected project, kept on every link; null is `All projects`. */
  project: string | null;
}): PaletteItem[] {
  return [
    ...pages.map((page) => ({
      key: `page ${page.href}`,
      label: page.title,
      meta: "Page",
      href: withProject(page.href, project),
    })),
    ...tasks.toReversed().map((task) => ({
      key: `task ${task.id}`,
      label: task.title,
      id: task.id,
      meta: `${projectNames[task.project_id] ?? task.project_id}, ${STATUS_WORDS[task.status]}`,
      // A plugin kind has no area; its detail page lives under the Build route.
      href: withProject(
        taskHref(AREAS.find((area) => area === task.kind) ?? "build", task.id),
        project,
      ),
    })),
  ];
}

/** How well an item matches the typed words; lower is better, null is no match. */
function rank(item: PaletteItem, query: string): number | null {
  const id = item.id?.toLowerCase();
  const label = item.label.toLowerCase();
  if (id === query) return 0;
  if (id?.startsWith(query) === true) return 1;
  if (label.startsWith(query)) return 2;
  if (label.includes(query) || id?.includes(query) === true) return 3;
  const words = query.split(/\s+/);
  const text = `${id ?? ""} ${label}`;
  return words.every((word) => text.includes(word)) ? 4 : null;
}

/**
 * The items that match `query` by task id or by title, best first: an exact id, an id that starts
 * with the query, a title that starts with it, then any id or title that contains every word.
 * An empty query keeps the order. At most `limit` items.
 */
export function filterItems(
  items: readonly PaletteItem[],
  query: string,
  limit = 50,
): PaletteItem[] {
  const typed = query.trim().toLowerCase();
  if (typed === "") return items.slice(0, limit);
  return items
    .map((item, index) => ({ item, index, rank: rank(item, typed) }))
    .filter(
      (entry): entry is { item: PaletteItem; index: number; rank: number } => entry.rank !== null,
    )
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, limit)
    .map((entry) => entry.item);
}
