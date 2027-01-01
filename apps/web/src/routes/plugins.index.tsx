import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { AppLink } from "../features/cards/index.ts";
import { PluginsPage } from "../features/plugins/PluginsPage.tsx";
import { useAction } from "../lib/action.ts";
import { Loaded } from "../lib/Loaded.tsx";
import { rpc, rpcQuery } from "../lib/rpc.ts";
import { titleHead } from "../lib/title.ts";

export const Route = createFileRoute("/plugins/")({
  head: titleHead("Plugins"),
  component: PluginsRoute,
});

function PluginsRoute() {
  const plugins = useQuery(rpcQuery("plugin.list", {}));
  const projects = useQuery(rpcQuery("project.list", {}));
  const action = useAction([["plugin.list"], ["settings.agents"]]);
  return (
    <Loaded query={plugins}>
      {(data) => (
        <PluginsPage
          plugins={data}
          projects={projects.data ?? []}
          onAdd={(input) => action.runAsync(() => rpc("plugin.add", input))}
          renderLink={(href, children) => <AppLink href={href}>{children}</AppLink>}
        />
      )}
    </Loaded>
  );
}
