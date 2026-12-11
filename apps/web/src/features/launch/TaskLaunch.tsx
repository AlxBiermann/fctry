import type { Card, Launcher, StageDriver, TaskDetail } from "@fctry/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, type ReactNode } from "react";
import { TextButton } from "../../components/index.ts";
import { useAction } from "../../lib/action.ts";
import type { KeyPrefix } from "../../lib/events.ts";
import { renderLauncherPrompt } from "../../lib/prompt.ts";
import { rpc, rpcQuery } from "../../lib/rpc.ts";
import { usePlugins } from "../plugin-ui/index.ts";
import type { CopyTarget, ResolveCopy } from "./CopyLaunchDialog.tsx";
import { viaHerdr } from "./herdrError.tsx";
import { LaunchControl } from "./LaunchControl.tsx";
import { launchersFor, preferredLauncher } from "./launchers.ts";
import { PluginActionButtons, usePluginActions, type PluginActions } from "./PluginActions.tsx";

const REFRESH: readonly KeyPrefix[] = [["board.get"], ["dashboard.get"], ["task.get"]];

/** The prompt and working directory of a launcher for a task, for the copy field. */
export function copyTarget(launcher: Launcher, task: TaskDetail): CopyTarget {
  return {
    prompt: renderLauncherPrompt(launcher.prompt, task),
    cwd: task.worktree_path ?? task.project.repoPath,
  };
}

/** Reads the task fresh (or uses the one given) to fill the copy field; keeps its identity. */
export function useResolveCopy(taskId: string, task?: TaskDetail): ResolveCopy {
  const client = useQueryClient();
  return useCallback(
    async (launcher: Launcher) => {
      const data =
        task ?? (await client.query({ ...rpcQuery("task.get", { id: taskId }), staleTime: 0 }));
      return copyTarget(launcher, data);
    },
    [client, task, taskId],
  );
}

/**
 * What a board card in a stage with `driver` offers for its agent: `focus` when its agent is live
 * in herdr, `launch` when no agent is attached to an active task (none yet or its session ended),
 * and nothing while an agent works outside herdr, when the card is stale or paused (its footer
 * offers `Continue task`).
 */
export function cardAgentAction(card: Card, driver: StageDriver | null): "launch" | "focus" | null {
  if (driver !== "agent" || (card.status !== "active" && card.status !== "paused")) return null;
  if (card.agent?.herdrName != null) return "focus";
  if (card.stale || card.status === "paused") return null;
  return card.agentAttached ? null : "launch";
}

interface TaskLaunchProps {
  taskId: string;
  /** The loaded task on the detail page; a card reads it when the copy field opens. */
  task?: TaskDetail;
  launchers: readonly Launcher[];
  herdr: boolean;
  inHerdr: boolean;
  preferred: string;
  onLaunch: (taskId: string, launcher: string) => void;
  onFocus: (taskId: string) => void;
  disabled: boolean;
}

function TaskLaunch({ taskId, task, onLaunch, onFocus, ...rest }: TaskLaunchProps) {
  const resolveCopy = useResolveCopy(taskId, task);
  return (
    <LaunchControl
      {...rest}
      taskId={taskId}
      resolveCopy={resolveCopy}
      onLaunch={(launcher) => {
        onLaunch(taskId, launcher);
      }}
      onFocus={() => {
        onFocus(taskId);
      }}
    />
  );
}

export interface LaunchControls {
  /** The `launch` slot of a board card in a stage with `driver`. */
  card: (card: Card, driver: StageDriver | null) => ReactNode;
  /**
   * The `launch` slot of the detail header. `agent: false` leaves out `Launch agent` where no
   * agent works on the task: a human stage, a paused or stale task, a task that needs a human.
   */
  detail: (task: TaskDetail, agent?: boolean) => ReactNode;
  /** Runs a plugin action (confirming first when it asks); for templates with their own buttons. */
  requestAction: PluginActions["request"];
  /** Runs a board action of the board's project (null: every project), confirming when it asks. */
  requestBoardAction: PluginActions["requestBoard"];
  pending: boolean;
  /** Why the last launch, focus or plugin action failed; null otherwise. */
  error: string | null;
  /** The outcome of the last plugin action that succeeded. */
  status: string | null;
  /** The confirmation dialog of a plugin action; place it once in the page. */
  dialog: ReactNode;
}

/**
 * Launch controls and plugin actions for the `launch` slots of a page: `Launch agent` (a menu of
 * the launchers with herdr, the copy field without), `Focus in herdr` for a task with an agent
 * there, and the task's plugin actions as text buttons.
 */
export function useLaunchControls(): LaunchControls {
  const settings = useQuery(rpcQuery("settings.get", {}));
  const { plugins } = usePlugins();
  const herdrAction = useAction(REFRESH);
  const actions = usePluginActions(REFRESH);
  const config = settings.data?.config;
  const disabled = herdrAction.pending || actions.pending;

  function launchControl(
    taskId: string,
    projectId: string,
    inHerdr: boolean,
    preferred: string,
    task?: TaskDetail,
  ): ReactNode {
    if (config === undefined) return null;
    return (
      <TaskLaunch
        taskId={taskId}
        {...(task === undefined ? {} : { task })}
        launchers={launchersFor(config.launchers, plugins, projectId)}
        herdr={config.herdr.enabled}
        inHerdr={config.herdr.enabled && inHerdr}
        preferred={preferred}
        onLaunch={(id, launcher) => {
          herdrAction.run(() => viaHerdr(() => rpc("herdr.launch", { id, launcher })));
        }}
        onFocus={(id) => {
          herdrAction.run(() => viaHerdr(() => rpc("herdr.focus", { id })));
        }}
        disabled={disabled}
      />
    );
  }

  function card(entry: Card, driver: StageDriver | null): ReactNode {
    const offer = cardAgentAction(entry, driver);
    const focus = offer === "focus" && config?.herdr.enabled === true;
    // The bump and pr templates show their plugin actions themselves.
    const actionList = entry.card === "bump" || entry.card === "pr" ? [] : entry.actions;
    if (offer !== "launch" && !focus && actionList.length === 0) return null;
    return (
      <>
        {offer === "launch"
          ? launchControl(
              entry.id,
              entry.projectId,
              false,
              preferredLauncher({ started: entry.startedAt !== null, reviewer: false }),
            )
          : null}
        {focus ? (
          <TextButton
            disabled={disabled}
            onClick={() => {
              herdrAction.run(() => viaHerdr(() => rpc("herdr.focus", { id: entry.id })));
            }}
          >
            Focus in herdr
          </TextButton>
        ) : null}
        <PluginActionButtons
          taskId={entry.id}
          actions={actionList}
          onRequest={actions.request}
          disabled={disabled}
        />
      </>
    );
  }

  function detail(task: TaskDetail, agent = true): ReactNode {
    const stage = task.process.stages.find((candidate) => candidate.id === task.stage);
    const open =
      agent && task.status !== "done" && task.status !== "cancelled" && stage?.terminal !== true;
    return (
      <>
        {open
          ? launchControl(
              task.id,
              task.project_id,
              task.agent?.herdrName !== undefined,
              preferredLauncher({
                started: task.started_at !== null,
                reviewer: stage?.role === "reviewer",
              }),
              task,
            )
          : null}
        <PluginActionButtons
          taskId={task.id}
          actions={task.actions}
          onRequest={actions.request}
          disabled={disabled}
        />
      </>
    );
  }

  return {
    card,
    detail,
    requestAction: actions.request,
    requestBoardAction: actions.requestBoard,
    pending: disabled,
    error: herdrAction.error ?? actions.error,
    status: actions.status,
    dialog: actions.dialog,
  };
}
