import { stat } from "node:fs/promises";
import { join } from "node:path";
import { CORE_PLUGIN_ID, PLUGIN_MANIFEST_FILE, placementOf } from "@fctry/core";
import type { AvailableAction, PluginAction, PluginManifest, Task } from "@fctry/core";
import { readManifest } from "../../process-loader.ts";
import type { CommandRegistry, Engine } from "../../types.ts";
import { hostOf } from "../plugins/index.ts";

export interface LoadedManifest {
  pluginId: string;
  /** The project of a project plugin; null for every project. */
  projectId: string | null;
  manifest: PluginManifest;
}

let coreCache: { dir: string; mtimeMs: number; manifest: PluginManifest } | null = null;

/** The core plugin's manifest, read again when the file changed; null when it cannot be read. */
async function coreManifest(dir: string): Promise<PluginManifest | null> {
  try {
    const { mtimeMs } = await stat(join(dir, PLUGIN_MANIFEST_FILE));
    if (coreCache?.dir === dir && coreCache.mtimeMs === mtimeMs) return coreCache.manifest;
    const manifest = await readManifest(dir);
    coreCache = { dir, mtimeMs, manifest };
    return manifest;
  } catch {
    // A core manifest that went missing or broke offers nothing; the plugins module reports it.
    return null;
  }
}

/**
 * The manifests of the core plugin and every enabled plugin. A plugin's manifest is the one it
 * was approved and loaded with, never one changed on disk since, so an unapproved edit cannot add
 * or change an offered action.
 */
export async function enabledManifests(engine: Engine): Promise<LoadedManifest[]> {
  const loaded: LoadedManifest[] = [];
  const core = await coreManifest(engine.corePluginDir);
  if (core !== null) loaded.push({ pluginId: CORE_PLUGIN_ID, projectId: null, manifest: core });
  const host = hostOf(engine);
  for (const plugin of engine.store.plugins.list()) {
    if (plugin.id === CORE_PLUGIN_ID || !plugin.enabled || plugin.state !== "enabled") continue;
    const manifest = host.loadedManifest(plugin.id);
    if (manifest !== null)
      loaded.push({ pluginId: plugin.id, projectId: plugin.projectId, manifest });
  }
  return loaded;
}

function offered(
  pluginId: string,
  action: PluginAction,
  agent?: AvailableAction["agent"],
): AvailableAction {
  return {
    plugin: pluginId,
    id: action.id,
    title: action.title,
    via: action.via,
    confirm: action.via === "agent" || (action.confirm ?? false),
    ...(action.via === "agent" && agent && { agent }),
  };
}

/**
 * The plugin actions offered on a task in its current stage, on its `card` or on its `detail`
 * page; `via: "herdr"` actions only while herdr is enabled, `via: "command"` actions only while
 * their command is registered.
 */
export function availableActions(
  manifests: readonly LoadedManifest[],
  task: Task,
  place: "card" | "detail",
  herdrEnabled: boolean,
  commands: Pick<CommandRegistry, "get">,
  agent?: AvailableAction["agent"],
): AvailableAction[] {
  return manifests
    .filter((entry) => entry.projectId === null || entry.projectId === task.project_id)
    .flatMap((entry) =>
      (entry.manifest.actions ?? [])
        .filter(
          (action) =>
            placementOf(action).includes(place) &&
            action.appliesTo.process === task.process_id &&
            (action.appliesTo.stages?.includes(task.stage) ?? true) &&
            (action.via !== "herdr" || herdrEnabled) &&
            (action.via !== "agent" || agent !== undefined) &&
            (action.via !== "command" || commands.get(action.run) !== null),
        )
        .map((action) => offered(entry.pluginId, action, agent)),
    );
}

/**
 * The board actions of the board of `process` for `projectId` (null: every project), while their
 * command is registered. A project plugin offers its board actions on its project's board only.
 */
export function boardActions(
  manifests: readonly LoadedManifest[],
  process: string,
  projectId: string | null,
  commands: Pick<CommandRegistry, "get">,
): AvailableAction[] {
  return manifests
    .filter((entry) => entry.projectId === null || entry.projectId === projectId)
    .flatMap((entry) =>
      (entry.manifest.actions ?? [])
        .filter(
          (action) =>
            placementOf(action).includes("board") &&
            action.appliesTo.process === process &&
            commands.get(action.run) !== null,
        )
        .map((action) => offered(entry.pluginId, action)),
    );
}
