import type { CommandOutput, PluginManifest } from "@fctry/core";
import { useQueries, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useEffect } from "react";
import { rpcQuery } from "../../lib/rpc.ts";
import type { PluginsState } from "./context.tsx";

/** An enabled plugin with its parsed manifest, as the UI extensions read it. */
export interface LoadedPlugin {
  id: string;
  version: string;
  /** The project of a project plugin; null for global and built-in plugins. */
  projectId: string | null;
  approved: boolean;
  manifest: PluginManifest;
}

const NOT_READY: PluginsState = { plugins: [], ready: false };

function toState(details: readonly UseQueryResult<CommandOutput<"plugin.get">>[]): PluginsState {
  return {
    ready: details.every((detail) => !detail.isPending),
    plugins: details.flatMap(({ data }) =>
      data?.manifest == null
        ? []
        : [
            {
              id: data.id,
              version: data.version,
              projectId: data.projectId,
              approved: data.approved,
              manifest: data.manifest,
            },
          ],
    ),
  };
}

/**
 * The enabled plugins whose manifest parses, built-in first (the order `herdr.launch` reads
 * launchers in). Reads `plugin.list`, then `plugin.get` of each enabled plugin; both follow the
 * plugin events through the shared query cache. The state keeps its identity until a result
 * changes.
 */
export function useEnabledPlugins(): PluginsState {
  const list = useQuery(rpcQuery("plugin.list", {}));
  const enabled = (list.data ?? [])
    .filter((plugin) => plugin.enabled && plugin.state === "enabled")
    .sort((a, b) => Number(b.scope === "builtin") - Number(a.scope === "builtin"));
  const state = useQueries({
    queries: enabled.map((plugin) => rpcQuery("plugin.get", { id: plugin.id })),
    combine: toState,
  });
  return list.isPending ? NOT_READY : state;
}

/** The URL of a plugin's UI module; the version makes a new release load fresh. */
export function pluginUiUrl(plugin: { id: string; version: string }): string {
  return `/api/plugins/${encodeURIComponent(plugin.id)}/ui.mjs?v=${encodeURIComponent(plugin.version)}`;
}

/**
 * Whether a plugin may put UI on the page: it declares `ui` and a human approved it. A plugin an
 * agent enabled without `ui` can neither add nor replace cards, tabs or views.
 */
export function rendersUi(plugin: LoadedPlugin): boolean {
  return plugin.approved && plugin.manifest.ui !== undefined;
}

export type ImportModule = (url: string) => Promise<unknown>;

const browserImport: ImportModule = (url) => import(/* @vite-ignore */ url);

/** `<id>@<version>` of every UI module imported or being imported in this page. */
const imported = new Set<string>();

/**
 * Imports the UI module of every approved plugin that declares `ui`, once per plugin version. A
 * module that fails to load defines nothing, so its elements show the fallback sentence; it is
 * tried again when the plugin list changes.
 */
export function loadPluginUi(
  plugins: readonly LoadedPlugin[],
  importModule: ImportModule = browserImport,
): void {
  for (const plugin of plugins) {
    if (!rendersUi(plugin)) continue;
    const key = `${plugin.id}@${plugin.version}`;
    if (imported.has(key)) continue;
    imported.add(key);
    importModule(pluginUiUrl(plugin)).catch(() => {
      imported.delete(key);
    });
  }
}

/** Loads the UI modules of the enabled plugins; place once at the app root. */
export function usePluginUi(plugins: readonly LoadedPlugin[]): void {
  useEffect(() => {
    loadPluginUi(plugins);
  }, [plugins]);
}
