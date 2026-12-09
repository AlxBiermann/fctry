import { createContext, use, type ReactNode } from "react";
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
