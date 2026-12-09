import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { AppLink } from "../features/cards/index.ts";
import { PluginDetailPage, type PluginAction } from "../features/plugins/PluginDetailPage.tsx";
import { useAction } from "../lib/action.ts";
import { Loaded } from "../lib/Loaded.tsx";
import { rpc, rpcQuery } from "../lib/rpc.ts";

export const Route = createFileRoute("/plugins/$id")({
  component: PluginRoute,
});

function run(action: PluginAction, id: string): Promise<unknown> {
  switch (action) {
    case "approve":
      return rpc("plugin.approve", { id });
    case "enable":
      return rpc("plugin.enable", { id });
    case "disable":
      return rpc("plugin.disable", { id });
    case "reload":
      return rpc("plugin.reload", { id });
  }
}

function PluginRoute() {
  const { id } = Route.useParams();
  const plugin = useQuery(rpcQuery("plugin.get", { id }));
  // Enabling or disabling a plugin can change processes, cards and skills everywhere.
  const action = useAction([
    ["plugin.get", { id }],
    ["plugin.list"],
    ["skill.list"],
    ["board.get"],
    ["dashboard.get"],
    ["task.get"],
  ]);
  return (
    <Loaded query={plugin}>
      {(data) => (
        <PluginDetailPage
          plugin={data}
          onAction={(next) => action.runAsync(() => run(next, id))}
          renderLink={(href, children) => <AppLink href={href}>{children}</AppLink>}
        />
      )}
    </Loaded>
  );
}
