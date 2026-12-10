import { stat } from "node:fs/promises";
import { join } from "node:path";
import { CORE_PLUGIN_ID, PLUGIN_MANIFEST_FILE } from "@fctry/core";
import type { AvailableAction, PluginManifest, Task } from "@fctry/core";
import { readManifest } from "../../process-loader.ts";
import type { CommandRegistry, Engine } from "../../types.ts";

export interface LoadedManifest {
  pluginId: string;
  /** The project of a project plugin; null for every project. */
  projectId: string | null;
  manifest: PluginManifest;
}

const cache = new Map<string, { mtimeMs: number; manifest: PluginManifest }>();

async function cachedManifest(dir: string): Promise<PluginManifest | null> {
  try {
    const { mtimeMs } = await stat(join(dir, PLUGIN_MANIFEST_FILE));
    const hit = cache.get(dir);
    if (hit?.mtimeMs === mtimeMs) return hit.manifest;
    const manifest = await readManifest(dir);
    cache.set(dir, { mtimeMs, manifest });
    return manifest;
  } catch {
    // A plugin whose manifest went missing or broke offers nothing; the plugins module reports it.
    return null;
  }
}

/** The manifests of the core plugin and every enabled plugin. */
export async function enabledManifests(engine: Engine): Promise<LoadedManifest[]> {
  const sources = [
    { id: CORE_PLUGIN_ID, path: engine.corePluginDir, projectId: null },
    ...engine.store.plugins
      .list()
      .filter(
        (plugin) => plugin.id !== CORE_PLUGIN_ID && plugin.enabled && plugin.state === "enabled",
      ),
  ];
  const loaded: LoadedManifest[] = [];
  for (const source of sources) {
    const manifest = await cachedManifest(source.path);
    if (manifest !== null) {
      loaded.push({ pluginId: source.id, projectId: source.projectId, manifest });
    }
  }
  return loaded;
}

/**
 * The plugin actions offered on a task in its current stage; `via: "herdr"` actions only while
 * herdr is enabled, `via: "command"` actions only while their command is registered.
 */
export function availableActions(
  manifests: readonly LoadedManifest[],
  task: Task,
  herdrEnabled: boolean,
  commands: Pick<CommandRegistry, "get">,
): AvailableAction[] {
  return manifests
    .filter((entry) => entry.projectId === null || entry.projectId === task.project_id)
    .flatMap((entry) =>
      (entry.manifest.actions ?? [])
        .filter(
          (action) =>
            action.appliesTo.process === task.process_id &&
            (action.appliesTo.stages?.includes(task.stage) ?? true) &&
            (action.via !== "herdr" || herdrEnabled) &&
            (action.via !== "command" || commands.get(action.run) !== null),
        )
        .map((action) => ({
          plugin: entry.pluginId,
          id: action.id,
          title: action.title,
          via: action.via,
          confirm: action.confirm ?? false,
        })),
    );
}
