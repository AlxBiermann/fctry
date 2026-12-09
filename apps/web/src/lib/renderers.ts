import { createElement } from "react";
import { DETAIL_TABS, type TaskDetail } from "@fctry/core";
import { cardRenderers, type CardRenderer } from "../features/cards/index.ts";
import type { TabRenderers } from "../features/detail/index.ts";
import {
  PluginCard,
  PluginTab,
  rendersUi,
  type LoadedPlugin,
} from "../features/plugin-ui/index.ts";
import type { PluginViewLink } from "../shell/index.ts";

/** A plugin that may put UI on the page (`ui` declared, approved) for the project. */
function appliesToProject(plugin: LoadedPlugin, projectId: string | undefined): boolean {
  return rendersUi(plugin) && (plugin.projectId === null || plugin.projectId === projectId);
}

const BUILTIN_TABS: readonly string[] = DETAIL_TABS;

/** `cardRenderers` with {@link PluginCard} registered for every card id an approved UI plugin declares. */
export function cardRenderersWith(
  plugins: readonly LoadedPlugin[],
): Readonly<Record<string, CardRenderer>> {
  const renderers: Record<string, CardRenderer> = { ...cardRenderers };
  for (const plugin of plugins.filter(rendersUi)) {
    for (const card of Object.keys(plugin.manifest.cards ?? {})) renderers[card] = PluginCard;
  }
  return renderers;
}

/**
 * The plugin tabs of a task's detail page: each tab of an approved UI plugin that applies to the
 * task's project and lists the task's process (a tab without `processes` applies to every one). A tab named like a
 * built-in tab is ignored.
 */
export function tabRenderersFor(task: TaskDetail, plugins: readonly LoadedPlugin[]): TabRenderers {
  const renderers: Record<string, TabRenderers[string]> = {};
  for (const plugin of plugins) {
    if (!appliesToProject(plugin, task.project_id)) continue;
    for (const tab of plugin.manifest.tabs ?? []) {
      // A built-in tab always wins over a plugin tab of the same id.
      if (BUILTIN_TABS.includes(tab.id)) continue;
      if (tab.processes !== undefined && !tab.processes.includes(task.process_id)) continue;
      renderers[tab.id] = {
        label: tab.title,
        render: (current) =>
          createElement(PluginTab, { plugin: plugin.id, tag: tab.element, task: current }),
      };
    }
  }
  return renderers;
}

/** The sidebar links of the views of the enabled plugins for the selected project. */
export function pluginViewLinks(
  plugins: readonly LoadedPlugin[],
  projectId: string | undefined,
): PluginViewLink[] {
  return plugins
    .filter((plugin) => appliesToProject(plugin, projectId))
    .flatMap((plugin) =>
      (plugin.manifest.views ?? []).map((view) => ({
        href: `/views/${plugin.id}/${view.id}`,
        title: view.title,
      })),
    );
}
