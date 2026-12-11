import { createFileRoute, Navigate } from "@tanstack/react-router";
import { PluginSettingsPage } from "../features/plugin-settings/PluginSettingsPage.tsx";
import { usePluginSettingsList } from "../features/plugins/settingsPage.ts";
import { ActionError, AdminPage } from "../features/settings/AdminLayout.tsx";
import { SettingsNav } from "../features/settings/SettingsNav.tsx";
import { titleHead } from "../lib/title.ts";

export const Route = createFileRoute("/settings/plugins/")({
  head: titleHead("Plugin settings"),
  component: PluginSettingsIndexRoute,
});

/** Settings, Plugins: the settings page of the first plugin that offers one. */
function PluginSettingsIndexRoute() {
  const { project } = Route.useSearch();
  const { ready, error, plugins } = usePluginSettingsList();
  const nav = <SettingsNav current="plugins" project={project} />;
  if (error !== null) {
    return (
      <AdminPage title="Plugin settings" nav={nav}>
        <ActionError message={error} />
      </AdminPage>
    );
  }
  if (!ready) {
    return (
      <AdminPage title="Plugin settings" nav={nav}>
        <p className="t-meta" role="status">
          Loading.
        </p>
      </AdminPage>
    );
  }
  const [first] = plugins;
  if (first !== undefined) {
    return (
      <Navigate
        to="/settings/plugins/$pluginId"
        params={{ pluginId: first.id }}
        search={(previous) => previous}
        replace
      />
    );
  }
  return (
    <PluginSettingsPage
      plugins={[]}
      plugin={null}
      projects={[]}
      nav={nav}
      onConfigure={() => undefined}
      onRunButton={() => Promise.resolve(null)}
    />
  );
}
