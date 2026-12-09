import { useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { CopyBlock } from "../features/settings/AdminLayout.tsx";
import { useAction } from "./action.ts";
import { Modal } from "./Modal.tsx";
import { renderLauncherPrompt } from "./prompt.ts";
import { rpc, rpcQuery } from "./rpc.ts";

/** The launchers the UI's own buttons use: `Start build`/`Start` and `Continue task`. */
export type LauncherId = "start" | "continue";

interface CopyLaunch {
  taskId: string;
  title: string;
  prompt: string;
  cwd: string;
}

export interface Launch {
  /**
   * Gets an agent working on a task: with herdr enabled `herdr.launch` with the launcher, else a
   * dialog with the rendered prompt and the working directory to copy into an agent.
   */
  launch: (taskId: string, launcher: LauncherId) => void;
  pending: boolean;
  /** Why the last launch failed, as sentences; null after a success. */
  error: string | null;
  /** The copy dialog while it is open; place it once in the page. */
  dialog: ReactNode;
}

export function useLaunch(): Launch {
  const client = useQueryClient();
  const [shown, setShown] = useState<CopyLaunch | null>(null);
  const action = useAction([["board.get"], ["dashboard.get"], ["task.get"]]);

  function launch(taskId: string, launcher: LauncherId) {
    action.run(async () => {
      const settings = await client.query(rpcQuery("settings.get", {}));
      if (settings.config.herdr.enabled) {
        await rpc("herdr.launch", { id: taskId, launcher });
        return;
      }
      const config = settings.config.launchers.find((entry) => entry.id === launcher);
      if (config === undefined) {
        throw new Error(
          `There is no launcher with the id ${launcher}. Add it on the Settings page, then launch again.`,
        );
      }
      const task = await client.query({
        ...rpcQuery("task.get", { id: taskId }),
        staleTime: 0,
      });
      setShown({
        taskId,
        title: config.title,
        prompt: renderLauncherPrompt(config.prompt, task),
        cwd: task.worktree_path ?? task.project.repoPath,
      });
    });
  }

  const dialog =
    shown === null ? null : (
      <Modal
        title={`${shown.title} ${shown.taskId}`}
        wide
        sentence="herdr is off, so fctry does not start the agent. Open your agent in the working directory and give it this prompt."
        onClose={() => {
          setShown(null);
        }}
      >
        <CopyBlock label="Prompt" caption="prompt" text={shown.prompt} />
        <CopyBlock label="Working directory" caption="cwd" text={shown.cwd} />
      </Modal>
    );

  return { launch, pending: action.pending, error: action.error, dialog };
}
