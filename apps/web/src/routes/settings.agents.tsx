import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { AgentsPage } from "../features/settings/AgentsPage.tsx";
import { SettingsNav } from "../features/settings/SettingsNav.tsx";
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
  const action = useAction([["settings.agents"], ["settings.get"], ["project.list"]]);
  return (
    <Loaded query={agents}>
      {(view) => (
        <AgentsPage
          view={view}
          nav={<SettingsNav current="agents" project={project} />}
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
  );
}
