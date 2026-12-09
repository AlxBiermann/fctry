import type { Launcher } from "@fctry/core";
import { useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { useAction } from "../../lib/action.ts";
import { rpc, rpcQuery } from "../../lib/rpc.ts";
import { usePlugins } from "../plugin-ui/index.ts";
import { CopyLaunchDialog } from "./CopyLaunchDialog.tsx";
import { viaHerdr } from "./herdrError.tsx";
import { launchersFor } from "./launchers.ts";
import { useResolveCopy } from "./TaskLaunch.tsx";

/** The launchers the UI's own buttons use: `Start build`/`Start` and `Continue task`. */
export type LauncherId = "start" | "continue";

export interface Launch {
  /**
   * Gets an agent working on a task: with herdr enabled `herdr.launch` with the launcher, else the
   * copy field with the rendered prompt and the working directory to give an agent by hand.
   */
  launch: (taskId: string, launcher: LauncherId) => void;
  pending: boolean;
  /** Why the last launch failed, as sentences; null after a success. */
  error: string | null;
  /** The copy dialog while it is open; place it once in the page. */
  dialog: ReactNode;
}

interface Shown {
  taskId: string;
  launcher: LauncherId;
  launchers: readonly Launcher[];
}

export function useLaunch(): Launch {
  const client = useQueryClient();
  const { plugins } = usePlugins();
  const [shown, setShown] = useState<Shown | null>(null);
  const action = useAction([["board.get"], ["dashboard.get"], ["task.get"]]);

  function launch(taskId: string, launcher: LauncherId) {
    action.run(async () => {
      const settings = await client.query(rpcQuery("settings.get", {}));
      if (settings.config.herdr.enabled) {
        await viaHerdr(() => rpc("herdr.launch", { id: taskId, launcher }));
        return;
      }
      const task = await client.query(rpcQuery("task.get", { id: taskId }));
      setShown({
        taskId,
        launcher,
        launchers: launchersFor(settings.config.launchers, plugins, task.project_id),
      });
    });
  }

  const dialog =
    shown === null ? null : (
      <CopyDialog
        shown={shown}
        onClose={() => {
          setShown(null);
        }}
      />
    );

  return { launch, pending: action.pending, error: action.error, dialog };
}

function CopyDialog({ shown, onClose }: { shown: Shown; onClose: () => void }) {
  const resolve = useResolveCopy(shown.taskId);
  return (
    <CopyLaunchDialog
      taskId={shown.taskId}
      launchers={shown.launchers}
      initial={shown.launcher}
      resolve={resolve}
      onClose={onClose}
    />
  );
}
