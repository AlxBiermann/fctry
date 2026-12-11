import type { TaskDetail } from "@fctry/core";
import { usePluginFctry } from "./host.ts";
import { PluginElement } from "./PluginElement.tsx";

export interface PluginTabProps {
  plugin: string;
  tag: string;
  task: TaskDetail;
}

/** A plugin tab on the detail page: its element with the task's `task.get` result. */
export function PluginTab({ plugin, tag, task }: PluginTabProps) {
  const fctry = usePluginFctry();
  return <PluginElement plugin={plugin} tag={tag} task={task} fctry={fctry} />;
}

export interface PluginViewProps {
  plugin: string;
  tag: string;
  /** The selected project (`project.get`); null for `All projects`. */
  project: unknown;
}

/**
 * A plugin view at `/views/<pluginId>/<viewId>` or a plugin's settings page element: the element
 * with the selected project.
 */
export function PluginView({ plugin, tag, project }: PluginViewProps) {
  const fctry = usePluginFctry();
  return <PluginElement plugin={plugin} tag={tag} project={project} fctry={fctry} />;
}
