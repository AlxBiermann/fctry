import type { GateConfigView } from "@fctry/core";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQueries, useQuery } from "@tanstack/react-query";
import { ProjectsPage } from "../features/projects/ProjectsPage.tsx";
import { useAction } from "../lib/action.ts";
import { Loaded } from "../lib/Loaded.tsx";
import { readStoredProject, storeProject } from "../lib/project.ts";
import { rpc, rpcQuery } from "../lib/rpc.ts";
import { titleHead } from "../lib/title.ts";

export const Route = createFileRoute("/projects")({
  head: titleHead("Projects"),
  component: ProjectsRoute,
});

function ProjectsRoute() {
  const navigate = useNavigate();
  const { project: selected } = Route.useSearch();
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
  // A task's detail carries its project (name, harness, settings): an update changes it too.
  const action = useAction([
    ["project.list"],
    ["gate.config"],
    ["dashboard.get"],
    ["settings.get"],
    ["board.get"],
    ["review.get"],
    ["task.get"],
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
              defaultReviewRounds={view.config.reviewRounds}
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
              onUpdate={(id, patch) =>
                action.runAsync(() => rpc("project.update", { id, ...patch }))
              }
              onRemove={async (id) => {
                await action.runAsync(() => rpc("project.remove", { id }));
                // A removed project cannot stay the filter of every view.
                if (readStoredProject() === id) storeProject(null);
                if (selected === id) {
                  void navigate({ to: ".", search: (prev) => ({ ...prev, project: undefined }) });
                }
              }}
            />
          )}
        </Loaded>
      )}
    </Loaded>
  );
}
