import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { SettingsNav } from "../features/settings/SettingsNav.tsx";
import { SettingsPage } from "../features/settings/SettingsPage.tsx";
import { useAction } from "../lib/action.ts";
import { Loaded } from "../lib/Loaded.tsx";
import { rpc, rpcQuery } from "../lib/rpc.ts";
import { titleHead } from "../lib/title.ts";

export const Route = createFileRoute("/settings/")({
  head: titleHead("Settings"),
  component: SettingsRoute,
});

function SettingsRoute() {
  const { project } = Route.useSearch();
  // Another tab, the CLI or an agent may have changed the settings while this page was away.
  const settings = useQuery({ ...rpcQuery("settings.get", {}), refetchOnWindowFocus: "always" });
  const release = useQuery(rpcQuery("release.status", {}));
  const client = useQueryClient();
  // The herdr toggle and the launchers change the launch controls on every task.
  const action = useAction([
    ["settings.get"],
    ["board.get"],
    ["review.get"],
    ["task.get"],
    ["task.list"],
    ["release.status"],
  ]);
  return (
    <Loaded query={settings}>
      {(data) => (
        <SettingsPage
          settings={data}
          onReviewRoundsChange={(reviewRounds) =>
            action.runAsync(() => rpc("settings.set", { reviewRounds }))
          }
          nav={<SettingsNav current="general" project={project} />}
          onHerdrChange={(enabled) =>
            action.runAsync(() => rpc("settings.set", { herdr: { enabled } }))
          }
          onHerdrClientChange={(client) =>
            action.runAsync(() => rpc("settings.set", { herdr: { client } }))
          }
          onLaunchersChange={(launchers) =>
            action.runAsync(() => rpc("settings.set", { launchers }))
          }
          release={release.data ?? null}
          onUpdateCheckChange={(updateCheck) =>
            action.runAsync(() => rpc("settings.set", { updateCheck }))
          }
          onCheckNow={async () => {
            const next = await rpc("release.status", { force: true });
            // The sidebar's notice reads the same query.
            client.setQueryData(rpcQuery("release.status", {}).queryKey, next);
            return next;
          }}
        />
      )}
    </Loaded>
  );
}
