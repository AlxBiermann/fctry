import {
  agentStage,
  type Card,
  type Launcher,
  type SessionRole,
  type StageDriver,
  type TaskDetail,
} from "@fctry/core";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useCallback, type ReactNode } from "react";
import { TextButton, buttonClassName, textButtonClassName } from "../../components/index.ts";
import { useAction } from "../../lib/action.ts";
import { renderLauncherPrompt } from "../../lib/prompt.ts";
import { rpc, rpcQuery } from "../../lib/rpc.ts";
import { AppLink, runHref } from "../cards/link.tsx";
import { usePlugins } from "../plugin-ui/index.ts";
import type { CopyTarget, ResolveCopy } from "./CopyLaunchDialog.tsx";
import { viaHerdr } from "./herdrError.tsx";
import { LaunchControl } from "./LaunchControl.tsx";
import { launchersFor, preferredLauncher } from "./launchers.ts";
import { PluginActionButtons, usePluginActions, type PluginActions } from "./PluginActions.tsx";
import { LAUNCH_REFRESH, launchRuntime, startAgent, type RuntimeConfig } from "./runtime.ts";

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
 * in herdr, `watch` when it runs headless (its run opens on the Agents page), `launch` when no
 * agent is attached to an active task (none yet or its session ended), and nothing while an agent
 * works outside fctry's runtimes or the footer offers to resume it.
 */
export function cardAgentAction(
  card: Card,
  driver: StageDriver | null,
): "launch" | "focus" | "watch" | null {
  if (card.status !== "active" && card.status !== "paused") return null;
  if (card.agent?.herdrName != null) return "focus";
  if (card.agent?.runId !== undefined) return "watch";
  if (driver !== "agent" || card.stale || card.status === "paused") return null;
  return card.agentAttached ? null : "launch";
}

/**
 * A query a launch control waits for until it answers or first fails: a failed read leaves the
 * control on its defaults instead of hiding it while the query retries.
 */
function settling(query: UseQueryResult): boolean {
  return query.isPending && query.failureCount === 0;
}

interface TaskLaunchProps {
  taskId: string;
  /** The loaded task on the detail page; a card reads it when the copy field opens. */
  task?: TaskDetail;
  launchers: readonly Launcher[];
  managed: boolean;
  preferred: string;
  onLaunch: (taskId: string, launcher: string) => void;
  disabled: boolean;
}

function TaskLaunch({ taskId, task, onLaunch, ...rest }: TaskLaunchProps) {
  const resolveCopy = useResolveCopy(taskId, task);
  return (
    <LaunchControl
      {...rest}
      taskId={taskId}
      resolveCopy={resolveCopy}
      onLaunch={(launcher) => {
        onLaunch(taskId, launcher);
      }}
    />
  );
}

function runLink(runId: string, projectId: string, approval: boolean, primary = false) {
  return (
    <AppLink
      href={runHref(runId, projectId)}
      className={primary ? buttonClassName : textButtonClassName}
    >
      {approval ? "Answer in Agents" : "Open in Agents"}
    </AppLink>
  );
}

export interface LaunchControls {
  /** The `launch` slot of a board card in a stage with `driver`. */
  card: (card: Card, driver: StageDriver | null) => ReactNode;
  /**
   * The `launch` slot of the detail header. `agent: false` leaves out `Start agent` where no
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
 * Offer a launcher or the live agent's controls, never both. Project-specific roles travel
 * with the board cards.
 */
export function useLaunchControls(): LaunchControls {
  const settings = useQuery(rpcQuery("settings.get", {}));
  const projects = useQuery(rpcQuery("project.list", {}));
  const { plugins } = usePlugins();
  const launchAction = useAction(LAUNCH_REFRESH);
  const actions = usePluginActions(LAUNCH_REFRESH);
  const config = settings.data?.config;
  const disabled = launchAction.pending || actions.pending;
  const ready = config !== undefined && !settling(projects);

  function launchControl(
    config: RuntimeConfig & { launchers: readonly Launcher[] },
    target: { taskId: string; projectId: string; processRef: string; role: SessionRole },
    preferred: string,
    task?: TaskDetail,
  ): ReactNode {
    const runtime = launchRuntime(
      config,
      task?.project.settings.agents ??
        projects.data?.find((project) => project.id === target.projectId)?.settings.agents,
      target.processRef,
      target.role,
    );
    return (
      <TaskLaunch
        taskId={target.taskId}
        {...(task === undefined ? {} : { task })}
        launchers={launchersFor(config.launchers, plugins, target.projectId)}
        managed={runtime !== null}
        preferred={preferred}
        onLaunch={(id, launcher) => {
          launchAction.run(() => startAgent(id, launcher));
        }}
        disabled={disabled}
      />
    );
  }

  function terminal(id: string, runId: string | undefined) {
    return (
      <TextButton
        disabled={disabled}
        onClick={() => {
          launchAction.run(() => viaHerdr(() => rpc("herdr.focus", { id, runId })));
        }}
      >
        Show terminal
      </TextButton>
    );
  }

  function card(entry: Card, driver: StageDriver | null): ReactNode {
    const offer = cardAgentAction(entry, driver);
    const focus = offer === "focus" && config?.herdr.enabled === true;
    // A herdr agent whose herdr is off since still has its run on the Agents page.
    const watch = focus ? undefined : entry.agent?.runId;
    // The bump and pr templates show their plugin actions themselves.
    const actionList = entry.card === "bump" || entry.card === "pr" ? [] : entry.actions;
    const launch =
      offer === "launch" && ready
        ? launchControl(
            config,
            {
              taskId: entry.id,
              projectId: entry.projectId,
              processRef: entry.process,
              role: entry.agentRole ?? "worker",
            },
            preferredLauncher({
              started: entry.startedAt !== null,
              reviewer: entry.agentRole === "reviewer",
            }),
          )
        : null;
    if (launch === null && !focus && !watch && actionList.length === 0) return null;
    return (
      <>
        {launch}
        {focus ? terminal(entry.id, entry.agent?.runId) : null}
        {watch === undefined
          ? null
          : runLink(watch, entry.projectId, entry.agent?.run?.approval === true)}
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
    const runId = task.agent?.runId;
    const inHerdr = task.agent?.herdrName !== undefined;
    const active = task.status === "active" && stage?.terminal !== true;
    const open = agent && active && runId === undefined && !inHerdr;
    const launchStage = agentStage(task.process, task);
    const role = launchStage?.role ?? "worker";
    return (
      <>
        {open && ready
          ? launchControl(
              config,
              {
                taskId: task.id,
                projectId: task.project_id,
                processRef: task.process_id,
                role,
              },
              preferredLauncher({
                started: task.started_at !== null,
                reviewer: role === "reviewer",
              }),
              task,
            )
          : null}
        {inHerdr && config?.herdr.enabled === true ? terminal(task.id, runId) : null}
        {runId === undefined
          ? null
          : runLink(
              runId,
              task.project_id,
              task.agent?.run?.approval === true,
              active && launchStage !== null,
            )}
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
    error: launchAction.error ?? actions.error,
    status: actions.status,
    dialog: actions.dialog,
  };
}
