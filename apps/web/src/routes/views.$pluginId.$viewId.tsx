import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { PluginView, rendersUi, usePlugins } from "../features/plugin-ui/index.ts";
import { AdminPage } from "../features/settings/AdminLayout.tsx";
import { rpcQuery } from "../lib/rpc.ts";

export const Route = createFileRoute("/views/$pluginId/$viewId")({
  component: PluginViewRoute,
});

/** A view an enabled plugin declares, given the selected project (null for `All projects`). */
function PluginViewRoute() {
  const { pluginId, viewId } = Route.useParams();
  const { project } = Route.useSearch();
  const { plugins, ready } = usePlugins();
  const selected = useQuery({
    ...rpcQuery("project.get", { id: project ?? "-" }),
    enabled: project !== undefined,
  });
  const plugin = plugins.find((candidate) => candidate.id === pluginId && rendersUi(candidate));
  const view = plugin?.manifest.views?.find((candidate) => candidate.id === viewId);

  if (plugin === undefined || view === undefined) {
    if (!ready) return null;
    return (
      <AdminPage title="View not found">
        <p>
          No enabled plugin {pluginId} has a view {viewId}. Enable the plugin on the Plugins page,
          or pick a view in the sidebar.
        </p>
      </AdminPage>
    );
  }
  if (project !== undefined && selected.isPending) return null;
  return (
    <AdminPage title={view.title}>
      <PluginView plugin={plugin.id} tag={view.element} project={selected.data ?? null} />
    </AdminPage>
  );
}
