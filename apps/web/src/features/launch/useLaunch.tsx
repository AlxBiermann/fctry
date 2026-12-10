import type { Launcher } from "@fctry/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { useAction } from "../../lib/action.ts";
import { rpc, rpcQuery } from "../../lib/rpc.ts";
import { usePlugins } from "../plugin-ui/index.ts";
import type { CopyText } from "../settings/AdminLayout.tsx";
import { CopyLaunchDialog } from "./CopyLaunchDialog.tsx";
import { viaHerdr } from "./herdrError.tsx";
import { launchersFor } from "./launchers.ts";
import { copyTarget, useResolveCopy } from "./TaskLaunch.tsx";

/** The launchers the UI's own buttons use: `Start build`/`Start` and `Continue task`. */
export type LauncherId = "start" | "continue";

export interface Launch {
  /**
   * Gets an agent working on a task: with herdr enabled `herdr.launch` with the launcher, else the
   * copy field with the rendered prompt and the working directory to give an agent by hand.
   */
  launch: (taskId: string, launcher: LauncherId) => void;
  /**
   * `Copy prompt`: starts nothing and puts the launcher's rendered prompt on the clipboard. A
   * prompt that cannot be rendered or copied opens the copy field, which shows why or the text.
   */
  copy: (taskId: string, launcher: LauncherId) => void;
  /** herdr is enabled: `launch` starts agents, so its buttons come with `Copy prompt`. */
  herdr: boolean;
  pending: boolean;
  /** Why the last launch failed, as sentences; null after a success. */
  error: string | null;
  /** `Prompt of Start copied.` after the last copy; null otherwise. */
  status: string | null;
  /** The copy dialog while it is open; place it once in the page. */
  dialog: ReactNode;
}

interface Shown {
  taskId: string;
  launcher: LauncherId;
  launchers: readonly Launcher[];
  /** The dialog belongs to `Copy prompt` with herdr on, not to a launch without herdr. */
  herdr: boolean;
}

/** `copyText` writes a prompt to the clipboard; the default is the browser's. */
export function useLaunch(
  copyText: CopyText = (text) => navigator.clipboard.writeText(text),
): Launch {
  const client = useQueryClient();
  const { plugins } = usePlugins();
  const herdr = useQuery(rpcQuery("settings.get", {})).data?.config.herdr.enabled === true;
  const [shown, setShown] = useState<Shown | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const action = useAction([["board.get"], ["dashboard.get"], ["task.get"]]);

  function launch(taskId: string, launcher: LauncherId) {
    setStatus(null);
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
        herdr: false,
      });
    });
  }

  function copy(taskId: string, launcherId: LauncherId) {
    setStatus(null);
    action.run(async () => {
      const settings = await client.query(rpcQuery("settings.get", {}));
      const task = await client.query({ ...rpcQuery("task.get", { id: taskId }), staleTime: 0 });
      const launchers = launchersFor(settings.config.launchers, plugins, task.project_id);
      const launcher = launchers.find((entry) => entry.id === launcherId);
      let copied = false;
      try {
        if (launcher !== undefined) {
          await copyText(copyTarget(launcher, task).prompt);
          copied = true;
        }
      } catch {
        // The copy field below shows why the prompt has no value, or the text to copy by hand.
      }
      if (copied && launcher !== undefined) setStatus(`Prompt of ${launcher.title} copied.`);
      else setShown({ taskId, launcher: launcherId, launchers, herdr: true });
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

  return { launch, copy, herdr, pending: action.pending, error: action.error, status, dialog };
}

function CopyDialog({ shown, onClose }: { shown: Shown; onClose: () => void }) {
  const resolve = useResolveCopy(shown.taskId);
  return (
    <CopyLaunchDialog
      taskId={shown.taskId}
      launchers={shown.launchers}
      initial={shown.launcher}
      resolve={resolve}
      herdr={shown.herdr}
      onClose={onClose}
    />
  );
}
