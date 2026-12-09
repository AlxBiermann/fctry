import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { SettingsPage } from "../features/settings/SettingsPage.tsx";
import { useAction } from "../lib/action.ts";
import { Loaded } from "../lib/Loaded.tsx";
import { rpc, rpcQuery } from "../lib/rpc.ts";
import { applyTheme, useTheme } from "../shell/index.ts";

export const Route = createFileRoute("/settings")({
  component: SettingsRoute,
});

function SettingsRoute() {
  const settings = useQuery(rpcQuery("settings.get", {}));
  const theme = useTheme();
  // The herdr toggle and the launchers change the launch controls on every task.
  const action = useAction([["settings.get"], ["board.get"], ["task.get"]]);
  return (
    <Loaded query={settings}>
      {(data) => (
        <SettingsPage
          settings={data}
          theme={theme}
          onThemeChange={applyTheme}
          onHerdrChange={(enabled) =>
            action.runAsync(() => rpc("settings.set", { herdr: { enabled } }))
          }
          onLaunchersChange={(launchers) =>
            action.runAsync(() => rpc("settings.set", { launchers }))
          }
        />
      )}
    </Loaded>
  );
}
