import {
  agentStage,
  resolveAgents,
  runtimeFor,
  runtimePluginId,
  SESSION_ROLES,
  stageOf,
  type AgentRun,
  type Agents,
  type AgentRuntimeId,
  type AgentRuntimeInfo,
  type SessionRole,
  type TaskDetail,
} from "@fctry/core";
import type { KeyPrefix } from "../../lib/events.ts";
import { rpc } from "../../lib/rpc.ts";
import { runtimeName } from "../agents/runs.ts";
import { viaHerdr } from "./herdrError.tsx";

/** The parts of `config.json` that decide where an agent starts. */
export interface RuntimeConfig {
  herdr: { enabled: boolean };
  agents: Agents;
  runtimes?: readonly AgentRuntimeInfo[] | undefined;
}

export interface InactiveRuntime {
  name: string;
  href: string;
}

/** An explicit inactive choice keeps its place. The copy field explains where to restore it. */
export function inactiveRuntime(
  config: RuntimeConfig,
  projectAgents: Agents | undefined,
  processRef: string,
  role: SessionRole,
): InactiveRuntime | undefined {
  if (!config.runtimes) return undefined;
  const kind = resolveAgents(config.agents, projectAgents ?? {}, processRef).runtime[role]?.kind;
  if (!kind || config.runtimes.some((entry) => entry.id === kind && entry.enabled))
    return undefined;
  const pluginId = runtimePluginId(kind);
  if (pluginId === null) return undefined;
  return {
    name: runtimeName(kind, config.runtimes),
    href: `/plugins/${encodeURIComponent(pluginId)}`,
  };
}

/**
 * A paused task in a stage no agent works (its gate, the human's spec approval or triage):
 * `Continue task` continues it with `agent.resume` and the stage goes on; no agent and no runtime
 * are involved.
 */
export function continuesWithoutAgent(
  task: Pick<TaskDetail, "status" | "stage" | "process">,
): boolean {
  return task.status === "paused" && agentStage(task.process, task) === null;
}

/** What the human saw of a task when they pressed `Start` or `Continue task`. */
export interface Seen {
  /** The task was paused: the launch continues it or does nothing, never starts it afresh. */
  paused: boolean;
  /** The stage when the action was offered, including on Home's `Needs you` rows. */
  stage: string;
}

/**
 * Why a launch the human asked for with `seen` must not run on `task` as it is now: it was
 * continued, paused or moved on since. null while the task is as the human saw it.
 */
export function staleLaunch(
  task: Pick<TaskDetail, "id" | "status" | "stage" | "process">,
  seen: Seen,
): string | null {
  const paused = task.status === "paused";
  if (seen.paused && !paused) {
    return `Task ${task.id} is no longer paused, so it was not continued. Check its current stage.`;
  }
  if (!seen.paused && paused) {
    return `Task ${task.id} was paused meanwhile, so no agent started. Continue the task instead.`;
  }
  if (seen.stage !== task.stage) {
    const title = stageOf(task.process, task.stage)?.title ?? task.stage;
    const outcome = paused ? "it was not continued" : "no agent started";
    return `Task ${task.id} is in ${title} now, so ${outcome}. Check its current stage.`;
  }
  return null;
}

/**
 * The launcher `agent.start` picks without one: `continue` for a paused task, `review` for a
 * reviewer, `start` from the first human stage or for a task never started, `continue` else.
 */
export function defaultLauncher(
  task: Pick<TaskDetail, "status" | "stage" | "process" | "started_at">,
): string {
  if (task.status === "paused") return "continue";
  if (agentStage(task.process, task)?.role === "reviewer") return "review";
  const first = task.process.stages[0];
  const initial = first?.id === task.stage && first.driver === "human";
  return initial || task.started_at === null ? "start" : "continue";
}

/**
 * Where an agent of `role` in a task of `processRef` starts: the runtime the project sets for the
 * role, else the one for all projects, else herdr while it is enabled. null means no runtime, so
 * the human gets the copy field. herdr counts only while it is enabled.
 */
export function launchRuntime(
  config: RuntimeConfig,
  projectAgents: Agents | undefined,
  processRef: string,
  role: SessionRole,
): AgentRuntimeId | null {
  const resolved = resolveAgents(config.agents, projectAgents ?? {}, processRef);
  return runtimeFor(resolved, role, config.herdr.enabled, config.runtimes)?.kind ?? null;
}

/**
 * Some task can start an agent: herdr is enabled or a role of some process has a runtime, for all
 * projects or in one of `projects`. Pages that list many tasks show `Copy prompt` beside `Start`
 * and `Continue task` then.
 */
export function anyRuntime(
  config: RuntimeConfig,
  projects: readonly { settings: { agents: Agents } }[],
): boolean {
  if (
    config.herdr.enabled &&
    (config.runtimes === undefined ||
      config.runtimes.some((runtime) => runtime.id === "herdr" && runtime.enabled))
  )
    return true;
  return [config.agents, ...projects.map((project) => project.settings.agents)].some((agents) =>
    Object.values(agents).some((entry) =>
      SESSION_ROLES.some((role) => {
        const kind = entry.runtime?.[role]?.kind;
        if (kind === undefined) return false;
        if (!config.runtimes) return kind !== "herdr";
        return (
          kind === "acp" ||
          kind === "pi" ||
          config.runtimes.some((runtime) => runtime.id === kind && runtime.enabled)
        );
      }),
    ),
  );
}

/** What a launch changes: the task on every page, the task lists and the list of runs. */
export const LAUNCH_REFRESH: readonly KeyPrefix[] = [
  ["board.get"],
  ["dashboard.get"],
  ["task.get"],
  ["task.list"],
  ["agent.list"],
];

/**
 * The runtime the agent of `task`'s stage starts in (see {@link launchRuntime}); null where no
 * agent works the stage or its role has no runtime.
 */
export function taskRuntime(
  config: RuntimeConfig,
  task: Pick<TaskDetail, "stage" | "process" | "process_id"> & {
    project: { settings: { agents: Agents } };
  },
): AgentRuntimeId | null {
  const stage = agentStage(task.process, task);
  if (stage === null) return null;
  const role = stage.role ?? "worker";
  return launchRuntime(config, task.project.settings.agents, task.process_id, role);
}

/**
 * Starts the agent of an active task's stage in its runtime with the launcher's prompt (a live
 * one gets the prompt); without a launcher `agent.start` picks the stage's. Resolves with the run,
 * null when the daemon started none. A herdr that is not running answers with the fixed sentence
 * of {@link viaHerdr}.
 */
export function startAgent(
  taskId: string,
  launcher: string | undefined,
  steering?: string,
): Promise<AgentRun | null> {
  return viaHerdr<AgentRun | null>(() =>
    rpc("agent.start", { id: taskId, launcher, steering: steering === "" ? undefined : steering }),
  );
}

/**
 * `Continue task` of a task paused in `pausedStage`: `agent.resume` resumes its agent from the
 * handover, or continues a stage no agent works and resolves with null. The daemon refuses when
 * the task is no longer paused in that stage, so a continue never turns into a start elsewhere.
 */
export function continueTask(
  taskId: string,
  pausedStage: string,
  steering?: string,
): Promise<AgentRun | null> {
  return viaHerdr<AgentRun | null>(() =>
    rpc("agent.resume", {
      id: taskId,
      pausedStage,
      steering: steering === "" ? undefined : steering,
    }),
  );
}
