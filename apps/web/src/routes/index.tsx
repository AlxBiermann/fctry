import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { HomeView } from "../features/home/index.ts";
import { LaunchError, useLaunch } from "../features/launch/index.ts";
import { Loaded } from "../lib/Loaded.tsx";
import { NewTaskDialog } from "../lib/NewTask.tsx";
import { rpcQuery } from "../lib/rpc.ts";
import { titleHead } from "../lib/title.ts";

export const Route = createFileRoute("/")({
  validateSearch: (search: Record<string, unknown>): { new?: 1 } =>
    search.new === 1 || search.new === "1" ? { new: 1 } : {},
  head: titleHead("Home"),
  component: Home,
});

function Home() {
  const navigate = useNavigate();
  const { project, new: creating } = Route.useSearch();
  const dashboard = useQuery(rpcQuery("dashboard.get", project === undefined ? {} : { project }));
  const agent = useLaunch();
  return (
    <>
      <LaunchError message={agent.error} />
      {agent.status === null ? null : (
        <p className="t-meta" role="status">
          {agent.status}
        </p>
      )}
      <Loaded query={dashboard}>
        {(data) => (
          <>
            <HomeView
              dashboard={data}
              copyPrompt={agent.managed}
              onAction={(taskId, card) => {
                if (card.type === "continue") {
                  agent.launch(taskId, "continue", { paused: card.paused, stage: card.stage });
                }
                if (card.type === "copy-prompt") agent.copy(taskId, card.launcher);
              }}
            />
            {creating && data.inFlight.length > 0 ? (
              <NewTaskDialog
                projects={data.inFlight.map((row) => ({
                  id: row.projectId,
                  name: row.projectName,
                }))}
                project={project}
                onClose={() => {
                  void navigate({ to: "/", search: { project }, replace: true });
                }}
              />
            ) : null}
          </>
        )}
      </Loaded>
      {agent.dialog}
    </>
  );
}
