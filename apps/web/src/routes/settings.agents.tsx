import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { AgentsPage } from "../features/settings/AgentsPage.tsx";
import { SettingsNav } from "../features/settings/SettingsNav.tsx";
import { T3Connection } from "../features/settings/T3Connection.tsx";
import { useAction } from "../lib/action.ts";
import { Loaded } from "../lib/Loaded.tsx";
import { rpc, rpcQuery } from "../lib/rpc.ts";
import { titleHead } from "../lib/title.ts";

export const Route = createFileRoute("/settings/agents")({
  head: titleHead("Agents"),
  component: AgentsRoute,
});

function AgentsRoute() {
  const navigate = useNavigate();
  const { project } = Route.useSearch();
  // Another tab, the CLI or an agent may have changed the agents while this page was away.
  const agents = useQuery({
    ...rpcQuery("settings.agents", project === undefined ? {} : { project }),
    refetchOnWindowFocus: "always",
  });
  // herdr's switch decides where a role without a runtime runs; the limits live in the config.
  const settings = useQuery({ ...rpcQuery("settings.get", {}), refetchOnWindowFocus: "always" });
  // A task's detail carries its project's settings, which decide where its agent starts.
  const action = useAction([
    ["settings.agents"],
    ["settings.get"],
    ["project.list"],
    ["task.get"],
    ["task.list"],
  ]);
  return (
    <Loaded query={agents}>
      {(view) => (
        <Loaded query={settings}>
          {({ config }) => (
            <AgentsPage
              view={view}
              nav={<SettingsNav current="agents" project={project} />}
              t3Connection={<T3Connection />}
              herdrEnabled={config.herdr.enabled}
              scheduler={config.scheduler}
              onSchedulerSave={(scheduler) =>
                action.runAsync(() => rpc("settings.set", { scheduler }))
              }
              onSave={(process, entry) =>
                action.runAsync(() =>
                  project === undefined
                    ? rpc("settings.set", { agents: { [process]: entry } })
                    : rpc("project.update", {
                        id: project,
                        settings: { agents: { [process]: entry } },
                      }),
                )
              }
              onShowAll={() => {
                void navigate({ to: ".", search: (prev) => ({ ...prev, project: undefined }) });
              }}
            />
          )}
        </Loaded>
      )}
    </Loaded>
  );
}
