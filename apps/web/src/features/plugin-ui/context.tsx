import { pluginRuntimeId, type AgentRuntimeInfo } from "@fctry/core";
import { createContext, use, useMemo, type ReactNode } from "react";
import type { LoadedPlugin } from "./plugins.ts";

export interface PluginsState {
  plugins: readonly LoadedPlugin[];
  /** The plugin list and every manifest were read; before that an unknown view is not yet a 404. */
  ready: boolean;
}

const PluginsContext = createContext<PluginsState>({ plugins: [], ready: false });

/** Makes the enabled plugins available to cards, tabs, views and launch controls below. */
export function PluginsProvider({ value, children }: { value: PluginsState; children: ReactNode }) {
  return <PluginsContext value={value}>{children}</PluginsContext>;
}

/** The enabled plugins with their manifests. */
export function usePlugins(): PluginsState {
  return use(PluginsContext);
}

/** Never offer a project plugin on another project's task. */
export function activeRuntimes(
  plugins: readonly LoadedPlugin[],
  projectId?: string,
): AgentRuntimeInfo[] {
  return plugins.flatMap(({ id, approved, manifest, projectId: scope }) =>
    approved && manifest.agentRuntime && (!projectId || scope === null || scope === projectId)
      ? [
          {
            id: pluginRuntimeId(id),
            pluginId: id,
            name: manifest.name,
            description: manifest.description ?? null,
            fields: manifest.agentRuntime.fields ?? [],
            enabled: true,
          },
        ]
      : [],
  );
}

/** Cards, task details and the Agents page share the approved names, even on a live board. */
export function usePluginRuntimes(projectId?: string) {
  const { plugins } = usePlugins();
  return useMemo(() => activeRuntimes(plugins, projectId), [plugins, projectId]);
}
