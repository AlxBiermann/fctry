import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { NotificationsPage, desktopPluginOf } from "../features/notify/index.ts";
import { pluginRpc } from "../features/plugin-ui/index.ts";
import { SettingsNav } from "../features/settings/SettingsNav.tsx";
import { useAction } from "../lib/action.ts";
import { rpc, rpcQuery } from "../lib/rpc.ts";
import { titleHead } from "../lib/title.ts";

export const Route = createFileRoute("/settings/notifications")({
  head: titleHead("Notifications"),
  component: NotificationsRoute,
});

function NotificationsRoute() {
  const { project } = Route.useSearch();
  // The desktop part; the browser part renders at once and never waits for it or fails on it.
  const notify = useQuery(rpcQuery("plugin.get", { id: "notify" }));
  const action = useAction([["plugin.get", { id: "notify" }], ["plugin.settings"]]);
  return (
    <NotificationsPage
      desktop={desktopPluginOf(notify)}
      nav={<SettingsNav current="notifications" project={project} />}
      onConfigure={(values) =>
        action.runAsync(() => rpc("plugin.configure", { id: "notify", values }))
      }
      // A button runs the plugin's own command as the human at this page.
      onRunButton={(command) => pluginRpc(command, {})}
    />
  );
}
