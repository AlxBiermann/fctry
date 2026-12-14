import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { PluginSettingsPage } from "../features/plugin-settings/PluginSettingsPage.tsx";
import { PluginView, pluginRpc } from "../features/plugin-ui/index.ts";
import { pluginSettingsHref, usePluginSettingsList } from "../features/plugins/settingsPage.ts";
import { ActionError, AdminPage } from "../features/settings/AdminLayout.tsx";
import { SettingsNav } from "../features/settings/SettingsNav.tsx";
import { useAction } from "../lib/action.ts";
import { withProject } from "../lib/project.ts";
import { rpc, rpcQuery } from "../lib/rpc.ts";
import { pageTitle, useDocumentTitle } from "../lib/title.ts";

export const Route = createFileRoute("/settings/plugins/$pluginId")({
  // The plugin's name arrives with `plugin.get`; until then the id stands in.
  head: ({ params }) => ({ meta: [{ title: pageTitle(params.pluginId) }] }),
  component: PluginSettingsRoute,
});

/** Settings, Plugins: one plugin's settings page beside the list of plugins that offer one. */
function PluginSettingsRoute() {
  const { pluginId } = Route.useParams();
  const { project } = Route.useSearch();
  const { ready, error, plugins } = usePluginSettingsList();
  const projects = useQuery(rpcQuery("project.list", {}));
  const selected = useQuery({
    ...rpcQuery("project.get", { id: project ?? "-" }),
    enabled: project !== undefined,
  });
  const action = useAction([["plugin.get", { id: pluginId }], ["plugin.settings"]]);
  const plugin = plugins.find((candidate) => candidate.id === pluginId) ?? null;
  useDocumentTitle(plugin?.name ?? (ready ? "Plugin settings" : undefined));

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

  const manifest = plugin?.manifest;
  // The plugin's own element renders only for an approved, running plugin with `ui`.
  const element =
    plugin !== null &&
    manifest?.settingsPage !== undefined &&
    manifest.ui !== undefined &&
    plugin.approved &&
    plugin.state === "enabled" &&
    (project === undefined || !selected.isPending) ? (
      <PluginView
        plugin={plugin.id}
        tag={manifest.settingsPage.element}
        project={selected.data ?? null}
      />
    ) : undefined;

  return (
    <PluginSettingsPage
      plugins={plugins}
      plugin={plugin}
      missing={plugin === null ? pluginId : undefined}
      projects={projects.data ?? []}
      selectedProject={project}
      element={element}
      nav={nav}
      pluginHref={(id) => withProject(pluginSettingsHref(id), project)}
      onConfigure={(values, forProject) =>
        action.runAsync(() =>
          rpc(
            "plugin.configure",
            forProject === undefined
              ? { id: pluginId, values }
              : { id: pluginId, project: forProject, values },
          ),
        )
      }
      onRunButton={async (command) => {
        // A button runs the plugin's own command as the human at this page.
        let result: unknown = null;
        await action.runAsync(async () => {
          result = await pluginRpc(command, {});
        });
        return result;
      }}
    />
  );
}
