import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { NotificationsPage, desktopPluginOf } from "../features/notify/index.ts";
import { SettingsNav } from "../features/settings/SettingsNav.tsx";
import { rpcQuery } from "../lib/rpc.ts";
import { titleHead } from "../lib/title.ts";

export const Route = createFileRoute("/settings/notifications")({
  head: titleHead("Notifications"),
  component: NotificationsRoute,
});

function NotificationsRoute() {
  const { project } = Route.useSearch();
  // The desktop part; the browser part renders at once and never waits for it or fails on it.
  const notify = useQuery(rpcQuery("plugin.get", { id: "notify" }));
  return (
    <NotificationsPage
      desktop={desktopPluginOf(notify)}
      nav={<SettingsNav current="notifications" project={project} />}
    />
  );
}
