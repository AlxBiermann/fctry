import type { TaskAgent, TaskStatus } from "@fctry/core";
import { withProject } from "../../lib/project.ts";
import { ACTIVITY_WORDS, areaOfKind, liveActivity } from "../agents/runs.ts";
import { runAction, runHref, taskHref } from "../cards/link.tsx";

/** One place the palette can go to: a page, a task or its current run. */
export interface PaletteItem {
  key: string;
  /** A run can disappear while selected. Only its own task may replace it. */
  fallbackKey?: string;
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
  agent?: TaskAgent | null;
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
 * Pages, then newest tasks first. Keep the task first for Enter; its live console follows it
 * and always opens in the run's project, even when searching from another project.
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
  const items: PaletteItem[] = pages.map((page) => ({
    key: `page ${page.href}`,
    label: page.title,
    meta: "Page",
    href: withProject(page.href, project),
  }));
  for (let index = tasks.length - 1; index >= 0; index--) {
    const task = tasks[index];
    if (task === undefined) continue;
    const projectName = projectNames[task.project_id] ?? task.project_id;
    const taskKey = `task ${task.id}`;
    items.push({
      key: taskKey,
      label: task.title,
      id: task.id,
      meta: `${projectName}, ${STATUS_WORDS[task.status]}`,
      href: withProject(taskHref(areaOfKind(task.kind), task.id), project),
    });
    const agent = task.agent;
    if (agent?.runId !== undefined && task.status !== "done" && task.status !== "cancelled") {
      items.push({
        key: `run ${agent.runId}`,
        fallbackKey: taskKey,
        label: `${runAction(agent.run?.approval)}: ${task.title}`,
        id: task.id,
        meta: `${projectName}, ${ACTIVITY_WORDS[liveActivity(agent)].toLowerCase()}`,
        href: runHref(agent.runId, task.project_id),
      });
    }
  }
  return items;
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
