import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { AppLink } from "../features/cards/index.ts";
import { pluginRpc } from "../features/plugin-ui/index.ts";
import { PluginDetailPage, type PluginAction } from "../features/plugins/PluginDetailPage.tsx";
import { useAction } from "../lib/action.ts";
import { Loaded } from "../lib/Loaded.tsx";
import { rpc, rpcQuery } from "../lib/rpc.ts";
import { pageTitle, useDocumentTitle } from "../lib/title.ts";

export const Route = createFileRoute("/plugins/$id")({
  // The plugin's name arrives with `plugin.get`; until then the id stands in.
  head: ({ params }) => ({ meta: [{ title: pageTitle(params.id) }] }),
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
  const navigate = useNavigate();
  const { id } = Route.useParams();
  const plugin = useQuery(rpcQuery("plugin.get", { id }));
  const projects = useQuery(rpcQuery("project.list", {}));
  useDocumentTitle(plugin.data?.name);
  // Enabling or disabling a plugin can change processes, cards and skills everywhere.
  const action = useAction([
    ["plugin.get", { id }],
    ["plugin.list"],
    ["plugin.settings"],
    ["skill.list"],
    ["board.get"],
    ["dashboard.get"],
    ["task.get"],
  ]);
  // Not `plugin.get` of this plugin: after its removal it is gone, and the page leaves.
  const removal = useAction([["plugin.list"], ["skill.list"], ["board.get"], ["dashboard.get"]]);
  return (
    <Loaded query={plugin}>
      {(data) => (
        <PluginDetailPage
          plugin={data}
          projects={projects.data ?? []}
          onAction={(next) => action.runAsync(() => run(next, id))}
          onRemove={async () => {
            await removal.runAsync(() => rpc("plugin.remove", { id }));
            void navigate({ to: "/plugins" });
          }}
          readFile={(path) => rpc("plugin.file", { id, path })}
          onConfigure={(values, project) =>
            action.runAsync(() =>
              rpc(
                "plugin.configure",
                project === undefined ? { id, values } : { id, project, values },
              ),
            )
          }
          onRunJob={(job) => action.runAsync(() => rpc("plugin.run", { id, job }))}
          onRunButton={async (command) => {
            // A button runs the plugin's own command as the human at this page.
            let result: unknown = null;
            await action.runAsync(async () => {
              result = await pluginRpc(command, {});
            });
            return result;
          }}
          renderLink={(href, children) => <AppLink href={href}>{children}</AppLink>}
        />
      )}
    </Loaded>
  );
}
