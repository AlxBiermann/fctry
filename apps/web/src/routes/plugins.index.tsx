import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { AppLink } from "../features/cards/index.ts";
import { PluginsPage } from "../features/plugins/PluginsPage.tsx";
import { Loaded } from "../lib/Loaded.tsx";
import { rpcQuery } from "../lib/rpc.ts";
import { titleHead } from "../lib/title.ts";

export const Route = createFileRoute("/plugins/")({
  head: titleHead("Plugins"),
  component: PluginsRoute,
});

function PluginsRoute() {
  const plugins = useQuery(rpcQuery("plugin.list", {}));
  return (
    <Loaded query={plugins}>
      {(data) => (
        <PluginsPage
          plugins={data}
          renderLink={(href, children) => <AppLink href={href}>{children}</AppLink>}
        />
      )}
    </Loaded>
  );
}
