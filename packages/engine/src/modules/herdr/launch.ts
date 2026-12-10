import {
  CORE_PLUGIN_ID,
  FctryError,
  harnessArgv,
  herdrAgentName,
  resolveAgents,
  stageOf,
} from "@fctry/core";
import type { Config, Launcher, Project, Task, TaskAgent } from "@fctry/core";
import { readManifest } from "../../process-loader.ts";
import type { Engine } from "../../types.ts";
import { createWorktree } from "../../worktree.ts";
import { hostOf } from "../plugins/index.ts";
import { clientFor } from "./client.ts";
import type { HerdrClient, LiveAgent } from "./client.ts";

/**
 * The launchers of `config.json`, then those of the core plugin and the loaded plugins of the
 * project; a plugin's come from the manifest it was approved and loaded with.
 */
export async function launchersFor(
  engine: Engine,
  config: Config,
  projectId: string,
): Promise<Launcher[]> {
  const launchers = [...config.launchers];
  try {
    launchers.push(...((await readManifest(engine.corePluginDir)).launchers ?? []));
  } catch {
    // A broken core manifest offers no launchers; the engine reports it at start.
  }
  const host = hostOf(engine);
  for (const plugin of engine.store.plugins.list()) {
    if (plugin.id === CORE_PLUGIN_ID) continue;
    if (plugin.projectId !== null && plugin.projectId !== projectId) continue;
    launchers.push(...(host.loadedManifest(plugin.id)?.launchers ?? []));
  }
  return launchers;
}

/** A launcher prompt with its `{task.id}`-style placeholders filled; `invalid_input` when one has no value. */
export function renderPrompt(template: string, task: Task, project: Project): string {
  const values = new Map<string, string | null>([
    ["task.id", task.id],
    ["task.title", task.title],
    ["task.branch", task.branch],
    ["task.worktree", task.worktree_path],
    ["project.id", project.id],
    ["project.repoPath", project.repoPath],
    ["pr.number", task.pr === null ? null : String(task.pr.number)],
    ["pr.url", task.pr?.url ?? null],
  ]);
  return template.replaceAll(/\{([^{}\s]+)\}/g, (match, key: string) => {
    const value = values.get(key);
    if (value === undefined || value === null) {
      throw new FctryError(
        "invalid_input",
        `Placeholder ${match} has no value for task ${task.id}`,
      );
    }
    return value;
  });
}

/** Creates the worktree a process wants when the task has none, as `task.start` does. */
async function ensureWorktree(engine: Engine, task: Task, project: Project): Promise<Task> {
  const process = engine.processes.effective(project.id, task.process_id);
  if (process.worktree === "none" || !project.settings.worktrees || task.worktree_path !== null) {
    return task;
  }
  const created = await createWorktree({
    repoPath: project.repoPath,
    defaultBranch: project.defaultBranch,
    taskId: task.id,
    title: task.title,
    mode: process.worktree,
  });
  const text =
    created.branch === null
      ? `Worktree created at ${created.path}, detached at ${created.baseRef}.`
      : `Worktree created at ${created.path} on ${created.branch}.`;
  return engine.store.transaction(() => {
    const after = engine.store.tasks.update(task.id, {
      worktree_path: created.path,
      branch: created.branch,
      base_ref: created.baseRef,
    });
    engine.emit({
      projectId: task.project_id,
      taskId: task.id,
      type: "task.note",
      actor: "system",
      data: { text },
    });
    return after;
  });
}

function sameAgent(a: TaskAgent | null, b: TaskAgent): boolean {
  return (
    a !== null &&
    a.label === b.label &&
    a.harness === b.harness &&
    a.herdrName === b.herdrName &&
    a.herdrWorkspace === b.herdrWorkspace &&
    a.herdrPane === b.herdrPane &&
    a.state === b.state
  );
}

/**
 * Writes `agent_json` with an `agent.state_changed` naming the herdr agent, when anything
 * changed; `to` is the new state (null when the herdr fields were cleared).
 */
function recordAgent(engine: Engine, taskId: string, name: string, next: TaskAgent): void {
  engine.store.transaction(() => {
    const task = engine.store.tasks.get(taskId);
    if (task === null || sameAgent(task.agent, next)) return;
    engine.store.tasks.update(taskId, { agent: next });
    engine.emit({
      projectId: task.project_id,
      taskId,
      type: "agent.state_changed",
      actor: "system",
      data: { name, from: task.agent?.state ?? null, to: next.state ?? null },
    });
  });
}

export interface LaunchResult {
  name: string;
  workspace: string;
  pane: string;
  prompt: string;
  reused: boolean;
}

/**
 * `herdr.launch`: sends the launcher's prompt to the task's live agent of the current stage's
 * role, or ensures the worktree and starts one with the prompt, in a workspace of its own (herdr)
 * or in the task's space (herdr-app). With `onlyIfLive` nothing is started and null is returned
 * when no agent is live.
 */
export async function launch(
  engine: Engine,
  config: Config,
  taskId: string,
  launcherId: string,
  opts: { onlyIfLive?: boolean } = {},
): Promise<LaunchResult | null> {
  let task = engine.store.tasks.get(taskId);
  if (task === null) throw new FctryError("not_found", `Task ${taskId} not found`);
  if (task.status === "done") throw new FctryError("conflict", "Task is done.");
  if (task.status === "cancelled") throw new FctryError("conflict", "Task is cancelled.");
  const project = engine.store.projects.get(task.project_id);
  if (project === null) throw new FctryError("not_found", `Project ${task.project_id} not found`);
  const launcher = (await launchersFor(engine, config, project.id)).find(
    (candidate) => candidate.id === launcherId,
  );
  if (launcher === undefined) throw new FctryError("not_found", `Launcher ${launcherId} not found`);
  const process = engine.processes.effective(project.id, task.process_id);
  const role = stageOf(process, task.stage)?.role ?? "worker";
  const name = herdrAgentName(task.id, role);
  // The launcher's harness, else the one of the role in this process, else the project's.
  const roleHarness = resolveAgents(config.agents, project.settings.agents, task.process_id)
    .harness[role];
  const command = harnessArgv(launcher.harness ?? roleHarness ?? project.harness);
  const harness = command[0];

  const client = clientFor(config);
  const live = await client.agent(name);
  if (live === null && opts.onlyIfLive === true) return null;
  if (live === null) task = await ensureWorktree(engine, task, project);
  const prompt = renderPrompt(launcher.prompt, task, project);

  let agent: LiveAgent;
  if (live === null) {
    agent = await client.start({
      name,
      command,
      cwd: task.worktree_path ?? project.repoPath,
      taskId: task.id,
      label: `${task.id} ${task.title}`,
      prompt,
    });
  } else {
    await client.prompt(name, prompt);
    agent = live;
  }

  recordAgent(engine, task.id, name, {
    label: task.agent?.label ?? name,
    harness: live === null ? harness : (task.agent?.harness ?? harness),
    herdrName: name,
    herdrWorkspace: agent.workspace,
    herdrPane: agent.pane,
    state: agent.state,
  });
  return { name, workspace: agent.workspace, pane: agent.pane, prompt, reused: live !== null };
}

/**
 * One poll round: refreshes the state of every task's herdr agent; an agent the client no longer
 * knows, or an error, clears its herdr fields.
 */
export async function pollAgents(engine: Engine, client: HerdrClient): Promise<void> {
  for (const task of engine.store.tasks.list()) {
    const agent = task.agent;
    const name = agent?.herdrName;
    if (agent === null || name === undefined) continue;
    let state: LiveAgent["state"] | null;
    try {
      state = (await client.agent(name))?.state ?? null;
    } catch (error) {
      if (!(error instanceof FctryError && error.code === "herdr_unavailable")) throw error;
      state = null;
    }
    // The agent may have been replaced while herdr answered.
    if (engine.store.tasks.get(task.id)?.agent?.herdrName !== name) continue;
    if (state === null) {
      recordAgent(engine, task.id, name, { label: agent.label, harness: agent.harness });
    } else if (state !== agent.state) {
      recordAgent(engine, task.id, name, { ...agent, state });
    }
  }
}
