import {
  agentStage,
  type AgentRun,
  type AgentRuntimeId,
  type Launcher,
  type SessionRole,
  type TaskDetail,
} from "@fctry/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { useAction } from "../../lib/action.ts";
import { rpcQuery } from "../../lib/rpc.ts";
import { roleLine } from "../agents/runs.ts";
import { activeRuntimes, usePlugins } from "../plugin-ui/context.tsx";
import type { CopyText } from "../settings/AdminLayout.tsx";
import { CopyLaunchDialog } from "./CopyLaunchDialog.tsx";
import { launchersFor } from "./launchers.ts";
import {
  anyRuntime,
  inactiveRuntime,
  continuesWithoutAgent,
  continueTask,
  defaultLauncher,
  LAUNCH_REFRESH,
  staleLaunch,
  startAgent,
  taskRuntime,
  type InactiveRuntime,
  type Seen,
} from "./runtime.ts";
import { SteeringDialog } from "./SteeringPrompt.tsx";
import { copyTarget, useResolveCopy } from "./TaskLaunch.tsx";

/** The launchers behind Start agent and Resume agent. */
export type LauncherId = "start" | "continue";

export interface Launch {
  /**
   * Gets an agent working on a task as the human `seen` it: in the runtime of the role the task's
   * stage leads to (`agent.start` with the launcher, `agent.resume` to continue a paused task in
   * the stage it was seen in), else the copy field with the rendered prompt and the working
   * directory to give an agent by hand. A task paused in a stage no agent works continues with
   * `agent.resume`; no agent starts. A task that changed since it was seen is left alone and the
   * error says why.
   */
  launch: (taskId: string, launcher: LauncherId, seen: Seen) => void;
  /**
   * `Start agent` of the Agents page: `launch` with the launcher `agent.start` picks for the
   * task's stage. Resolves with the run that started, or null when the copy field opened or the
   * task continued without an agent; rejects with the reason.
   */
  start: (taskId: string, seen: Seen, steering?: string) => Promise<AgentRun | null>;
  /**
   * `Copy prompt`: starts nothing and puts the launcher's rendered prompt on the clipboard. A
   * prompt that cannot be rendered or copied opens the copy field, which shows why or the text.
   */
  copy: (taskId: string, launcher: LauncherId) => void;
  /**
   * Some task on the page can start an agent (herdr is enabled or a role has a runtime): its
   * `Start` and `Continue task` come with `Copy prompt`.
   */
  managed: boolean;
  /**
   * `launch` starts an agent for this task rather than opening the copy field; false for a task
   * paused in a stage no agent works, which `Continue task` continues without any agent.
   */
  managedFor: (task: TaskDetail) => boolean;
  pending: boolean;
  /** Why the last launch failed, as sentences; null after a success. */
  error: string | null;
  /** `Prompt of Start copied.` after the last copy, `Agent started for B-14.` after a launch. */
  status: string | null;
  /** The launch or copy dialog while open; place it once in the page. */
  dialog: ReactNode;
}

interface CopyPlan {
  steering?: string | undefined;
  taskId: string;
  /** The launcher chosen when the copy field opens: a button's own, or the stage's default. */
  launcher: string;
  launchers: readonly Launcher[];
  /** The dialog belongs to `Copy prompt` of a task an agent could start for. */
  managed: boolean;
  inactive?: InactiveRuntime | undefined;
}

interface StartPlan {
  taskId: string;
  projectId: string;
  title: string;
  runtime: AgentRuntimeId;
  destination: string;
  role: SessionRole;
  launcher: LauncherId;
  seen: Seen;
}

/** `copyText` writes a prompt to the clipboard; the default is the browser's. */
export function useLaunch(
  copyText: CopyText = (text) => navigator.clipboard.writeText(text),
): Launch {
  const client = useQueryClient();
  const { plugins } = usePlugins();
  const settingsView = useQuery(rpcQuery("settings.get", {})).data;
  const config = settingsView?.config;
  const projects = useQuery(rpcQuery("project.list", {})).data;
  const [shown, setShown] = useState<CopyPlan | StartPlan | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const action = useAction(LAUNCH_REFRESH);
  // The dialog handles its own errors. Closing it must not leave the same failure on the page.
  const direct = useAction(LAUNCH_REFRESH);

  /**
   * Launches for `taskId` with `launcher` (undefined: the one `agent.start` picks for the stage),
   * only while the task is as the human `seen` it. Resolves with the run that started; null when
   * the copy field opened or the task continued without an agent.
   */
  async function begin(
    taskId: string,
    launcher: LauncherId | undefined,
    seen: Seen,
    steering?: string,
    confirmed?: StartPlan,
  ): Promise<AgentRun | null> {
    // The settings and the process decide the runtime, so the task is read fresh; a task that is
    // no longer as the human saw it is not launched in its new state.
    const [settings, task] = await Promise.all([
      client.query({ ...rpcQuery("settings.get", {}), staleTime: 0 }),
      client.query({ ...rpcQuery("task.get", { id: taskId }), staleTime: 0 }),
    ]);
    const stale = staleLaunch(task, seen);
    if (stale !== null) throw new Error(stale);
    if (task.status === "active" && task.agent?.runId !== undefined) {
      throw new Error(`Task ${task.id} already has an agent. Open it in Agents.`);
    }
    const role = agentStage(task.process, task)?.role ?? "worker";
    // Recheck the approved provider in this project, including after a dialog was left open.
    const runtimes =
      settings.herdrPlugin === undefined || continuesWithoutAgent(task)
        ? undefined
        : (
            await client.query({
              ...rpcQuery("settings.agents", { project: task.project_id }),
              staleTime: 0,
            })
          ).runtimes;
    const scoped = { ...settings.config, runtimes };
    const runtime = taskRuntime(scoped, task);
    // Direct actions have no input field. Recheck the task on submit, even for an empty draft.
    if (runtime !== null && launcher !== undefined) {
      const plan = {
        taskId,
        projectId: task.project_id,
        title: task.title,
        runtime,
        destination: roleLine({ role, runtime }, runtimes),
        role,
        launcher,
        seen,
      };
      if (confirmed === undefined) {
        setShown(plan);
        return null;
      }
      if (
        confirmed.runtime !== runtime ||
        confirmed.role !== role ||
        confirmed.projectId !== task.project_id
      ) {
        setShown(plan);
        throw new Error(
          "The agent settings changed. Check the updated role and runtime before trying again.",
        );
      }
    }
    if (task.status === "paused") {
      if (continuesWithoutAgent(task) || runtime !== null) {
        // The daemon checks the stage again: a task continued or moved since is refused.
        const run = await continueTask(taskId, task.stage, steering);
        setStatus(run === null ? `Task ${taskId} continued.` : `Agent resumed for ${taskId}.`);
        return run;
      }
    } else if (runtime !== null) {
      const run = await startAgent(taskId, launcher, steering);
      setStatus(`Agent ${launcher === "continue" ? "resumed" : "started"} for ${taskId}.`);
      return run;
    }
    setShown({
      taskId,
      launcher: launcher ?? defaultLauncher(task),
      steering,
      launchers: launchersFor(settings.config.launchers, plugins, task.project_id),
      managed: false,
      inactive: inactiveRuntime(scoped, task.project.settings.agents, task.process_id, role),
    });
    return null;
  }

  function launch(taskId: string, launcher: LauncherId, seen: Seen) {
    setStatus(null);
    action.run(() => begin(taskId, launcher, seen));
  }

  async function start(taskId: string, seen: Seen, steering?: string): Promise<AgentRun | null> {
    setStatus(null);
    const answer: { run: AgentRun | null } = { run: null };
    await action.runAsync(async () => {
      answer.run = await begin(taskId, undefined, seen, steering);
    });
    return answer.run;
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
      else setShown({ taskId, launcher: launcherId, launchers, managed: true });
    });
  }

  const dialog =
    shown === null ? null : "seen" in shown ? (
      <SteeringDialog
        key={shown.taskId}
        taskId={shown.taskId}
        title={shown.title}
        target={shown}
        resume={shown.launcher === "continue"}
        onClose={() => {
          // A role switched to manual while the dialog was open: keep the new copy field.
          setShown((current) => (current === shown ? null : current));
        }}
        onSubmit={(steering) =>
          direct.runAsync(() => begin(shown.taskId, shown.launcher, shown.seen, steering, shown))
        }
      />
    ) : (
      <CopyDialog
        shown={shown}
        onClose={() => {
          setShown(null);
        }}
      />
    );

  return {
    launch,
    start,
    copy,
    managed:
      config !== undefined &&
      anyRuntime(
        {
          ...config,
          runtimes: settingsView?.herdrPlugin === undefined ? undefined : activeRuntimes(plugins),
        },
        projects ?? [],
      ),
    managedFor: (task) =>
      config !== undefined &&
      !continuesWithoutAgent(task) &&
      taskRuntime(
        {
          ...config,
          runtimes:
            settingsView?.herdrPlugin === undefined
              ? undefined
              : activeRuntimes(plugins, task.project_id),
        },
        task,
      ) !== null,
    pending: action.pending || direct.pending,
    error: action.error,
    status,
    dialog,
  };
}

function CopyDialog({ shown, onClose }: { shown: CopyPlan; onClose: () => void }) {
  const resolve = useResolveCopy(shown.taskId);
  return (
    <CopyLaunchDialog
      taskId={shown.taskId}
      launchers={shown.launchers}
      initial={shown.launcher}
      initialSteering={shown.steering}
      resolve={resolve}
      managed={shown.managed}
      inactive={shown.inactive}
      onClose={onClose}
    />
  );
}
