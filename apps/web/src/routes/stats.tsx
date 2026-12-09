import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { STATS_PERIODS, StatsPage, type StatsPeriod } from "../features/stats/StatsPage.tsx";
import { Loaded } from "../lib/Loaded.tsx";
import { rpcQuery } from "../lib/rpc.ts";

interface StatsSearch {
  days?: StatsPeriod;
}

export const Route = createFileRoute("/stats")({
  validateSearch: (search: Record<string, unknown>): StatsSearch => {
    const days = STATS_PERIODS.find((period) => period === Number(search.days));
    return days === undefined ? {} : { days };
  },
  component: StatsRoute,
});

function StatsRoute() {
  const navigate = useNavigate();
  const { project, days = 30 } = Route.useSearch();
  const projects = useQuery(rpcQuery("project.list", {}));
  const stats = useQuery(
    rpcQuery("stats.get", project === undefined ? { days } : { project, days }),
  );
  return (
    <Loaded query={stats}>
      {(data) => (
        <StatsPage
          stats={data}
          projects={projects.data ?? []}
          onProjectChange={(next) => {
            void navigate({ to: ".", search: (prev) => ({ ...prev, project: next ?? undefined }) });
          }}
          onPeriodChange={(next) => {
            void navigate({ to: ".", search: (prev) => ({ ...prev, days: next }) });
          }}
        />
      )}
    </Loaded>
  );
}
