import type { GateConfigView } from "@fctry/core";
import { createFileRoute } from "@tanstack/react-router";
import { useQueries, useQuery } from "@tanstack/react-query";
import { ProjectsPage } from "../features/projects/ProjectsPage.tsx";
import { useAction } from "../lib/action.ts";
import { Loaded } from "../lib/Loaded.tsx";
import { rpc, rpcQuery } from "../lib/rpc.ts";
import { titleHead } from "../lib/title.ts";

export const Route = createFileRoute("/projects")({
  head: titleHead("Projects"),
  component: ProjectsRoute,
});

function ProjectsRoute() {
  const projects = useQuery(rpcQuery("project.list", {}));
  const settings = useQuery(rpcQuery("settings.get", {}));
  const configs = useQueries({
    queries: (projects.data ?? []).map((project) =>
      rpcQuery("gate.config", { project: project.id }),
    ),
  });
  const gateConfigs: Record<string, GateConfigView> = {};
  (projects.data ?? []).forEach((project, index) => {
    const config = configs[index]?.data;
    if (config !== undefined) gateConfigs[project.id] = config;
  });
  const action = useAction([
    ["project.list"],
    ["gate.config"],
    ["dashboard.get"],
    ["settings.get"],
  ]);
  return (
    <Loaded query={projects}>
      {(data) => (
        <Loaded query={settings}>
          {(view) => (
            <ProjectsPage
              projects={data}
              gateConfigs={gateConfigs}
              defaults={view.config.projectDefaults}
              onDefaultsChange={(patch) =>
                action.runAsync(() => rpc("settings.set", { projectDefaults: patch }))
              }
              onAdd={({ path, name }) =>
                action.runAsync(() =>
                  rpc("project.add", name === undefined ? { path } : { path, name }),
                )
              }
              onSettingsChange={(id, settings) =>
                action.runAsync(() => rpc("project.update", { id, settings }))
              }
              onHarnessChange={(id, harness) =>
                action.runAsync(() => rpc("project.update", { id, harness }))
              }
            />
          )}
        </Loaded>
      )}
    </Loaded>
  );
}
