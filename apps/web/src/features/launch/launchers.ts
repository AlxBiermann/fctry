import type { Launcher } from "@fctry/core";
import type { LoadedPlugin } from "../plugin-ui/plugins.ts";

/**
 * The launchers `herdr.launch` accepts for a task of `projectId`: those of `config.json`, then
 * those of the enabled plugins (built-in first) that apply to the project. An id appears once;
 * the first declaration wins, as it does in the daemon. `projectId` null keeps every plugin.
 */
export function launchersFor(
  config: readonly Launcher[],
  plugins: readonly LoadedPlugin[],
  projectId: string | null,
): Launcher[] {
  const all = [
    ...config,
    ...plugins
      .filter(
        (plugin) =>
          projectId === null || plugin.projectId === null || plugin.projectId === projectId,
      )
      .flatMap((plugin) => plugin.manifest.launchers ?? []),
  ];
  return all.filter((launcher, index) => all.findIndex((l) => l.id === launcher.id) === index);
}

/** The launcher a task most likely needs next: `review` for a reviewer stage, else start or continue. */
export function preferredLauncher(task: { started: boolean; reviewer: boolean }): string {
  if (task.reviewer) return "review";
  return task.started ? "continue" : "start";
}
