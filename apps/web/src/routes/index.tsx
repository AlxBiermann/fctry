import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { HomeView } from "../features/home/index.ts";
import { LaunchError, useLaunch } from "../features/launch/index.ts";
import { Loaded } from "../lib/Loaded.tsx";
import { rpcQuery } from "../lib/rpc.ts";
import { titleHead } from "../lib/title.ts";

export const Route = createFileRoute("/")({
  head: titleHead("Home"),
  component: Home,
});

function Home() {
  const { project } = Route.useSearch();
  const dashboard = useQuery(rpcQuery("dashboard.get", project === undefined ? {} : { project }));
  const agent = useLaunch();
  return (
    <>
      <LaunchError message={agent.error} />
      <Loaded query={dashboard}>
        {(data) => (
          <HomeView
            dashboard={data}
            onAction={(taskId, card) => {
              if (card.type === "continue") agent.launch(taskId, "continue");
            }}
          />
        )}
      </Loaded>
      {agent.dialog}
    </>
  );
}
