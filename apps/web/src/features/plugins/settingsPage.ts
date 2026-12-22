import type { CommandOutput, PluginDetail, PluginManifest, PluginSummary } from "@fctry/core";
import { useQueries, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useState } from "react";
import { errorText, rpcQuery } from "../../lib/rpc.ts";

/** Whether a plugin offers a settings page in Settings, Plugins. */
export function hasSettingsPage(manifest: PluginManifest): boolean {
  return (
    manifest.settingsPage !== undefined ||
    (manifest.settings ?? []).length > 0 ||
    (manifest.buttons ?? []).length > 0
  );
}

/** Settings, Plugins: the settings pages of the plugins. */
export const PLUGIN_SETTINGS_HREF = "/settings/plugins";

/** The settings page of one plugin: `/settings/plugins/<id>`. */
export function pluginSettingsHref(id: string): string {
  return `${PLUGIN_SETTINGS_HREF}/${encodeURIComponent(id)}`;
}

/** What to do on the plugin page before the plugin runs, by its state. */
export const PLUGIN_STEPS = {
  needs_approval: "Approve it on its plugin page",
  disabled: "Enable it on its plugin page",
  error: "It did not load: see why on its plugin page",
} as const;

/**
 * Whether a plugin's state asks for the human in the hold colour: it did not load, or a change of
 * its files withdrew an approval. One that was never approved is an offer, not a problem.
 */
export function pluginHolds(plugin: Pick<PluginSummary, "state" | "approvalReason">): boolean {
  return (
    plugin.state === "error" ||
    (plugin.state === "needs_approval" && plugin.approvalReason !== null)
  );
}

export interface PluginSettingsList {
  /**
   * The list and every plugin's details answered once. It stays true afterwards: a plugin added
   * later is left out until its details answer.
   */
  ready: boolean;
  /** Why the list failed before its first answer; null otherwise. */
  error: string | null;
  plugins: PluginDetail[];
}

function toList(details: readonly UseQueryResult<CommandOutput<"plugin.get">>[]): {
  settled: boolean;
  plugins: PluginDetail[];
} {
  return {
    settled: details.every((detail) => !detail.isPending),
    plugins: details.flatMap(({ data }) =>
      data?.manifest == null || !hasSettingsPage(data.manifest) ? [] : [data],
    ),
  };
}

/**
 * Every plugin with a parsed manifest that offers a settings page, in `plugin.list` order, also
 * disabled ones and ones waiting for approval. A plugin whose `plugin.get` failed is left out.
 */
export function usePluginSettingsList(): PluginSettingsList {
  const list = useQuery(rpcQuery("plugin.list", {}));
  const details = useQueries({
    queries: (list.data ?? []).map((plugin) => rpcQuery("plugin.get", { id: plugin.id })),
    combine: toList,
  });
  // Once loaded the page keeps rendering, so a pending detail or a failed refetch never unmounts
  // a form or an element with unsaved input.
  const settled = list.data !== undefined && details.settled;
  const [loaded, setLoaded] = useState(false);
  if (settled && !loaded) setLoaded(true);
  return {
    ready: loaded || settled,
    error: list.data === undefined && list.error !== null ? errorText(list.error) : null,
    plugins: details.plugins,
  };
}
