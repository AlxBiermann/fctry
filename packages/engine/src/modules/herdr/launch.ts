import { CORE_PLUGIN_ID, FctryError, herdrAgentName, stageOf } from "@fctry/core";
import type { AgentState, Config, Launcher, Project, Task, TaskAgent } from "@fctry/core";
import { readManifest } from "../../process-loader.ts";
import type { Engine } from "../../types.ts";
import { createWorktree } from "../../worktree.ts";
import {
  HERDR_NOT_FOUND,
  agentInfoSchema,
  herdr,
  parseResult,
  workspaceCreatedSchema,
} from "./connector.ts";

/** The launchers of `config.json`, then those of the core plugin and the enabled plugins of the project. */
export async function launchersFor(
  engine: Engine,
  config: Config,
  projectId: string,
): Promise<Launcher[]> {
  const sources = [
    { path: engine.corePluginDir, projectId: null as string | null },
    ...engine.store.plugins
      .list()
      .filter(
        (plugin) => plugin.id !== CORE_PLUGIN_ID && plugin.enabled && plugin.state === "enabled",
      ),
  ];
  const launchers = [...config.launchers];
  for (const source of sources) {
    if (source.projectId !== null && source.projectId !== projectId) continue;
    try {
      launchers.push(...((await readManifest(source.path)).launchers ?? []));
    } catch {
      // A plugin whose manifest broke offers no launchers; the plugins module reports it.
    }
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

/** `herdr agent get <name>`: the live agent, or null when herdr does not know it. */
async function liveAgent(name: string) {
  try {
    return parseResult(agentInfoSchema, await herdr(["agent", "get", name]), "agent get");
  } catch (error) {
    const unknownAgent =
      error instanceof FctryError &&
      error.code === "herdr_unavailable" &&
      error.message !== HERDR_NOT_FOUND;
    if (unknownAgent) return null;
    throw error;
  }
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
 * role, or ensures the worktree and starts one in a new workspace (`workspace create`,
 * `agent start`, `agent prompt`). With `onlyIfLive` nothing is started and null is returned when
 * no agent is live.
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
  const harness = launcher.harness ?? project.harness;

  const live = await liveAgent(name);
  if (live === null && opts.onlyIfLive === true) return null;
  if (live === null) task = await ensureWorktree(engine, task, project);
  const prompt = renderPrompt(launcher.prompt, task, project);

  let workspace: string;
  let pane: string;
  let state: AgentState;
  if (live !== null) {
    ({ workspace_id: workspace, pane_id: pane, agent_status: state } = live.agent);
  } else {
    const created = parseResult(
      workspaceCreatedSchema,
      await herdr([
        "workspace",
        "create",
        "--cwd",
        task.worktree_path ?? project.repoPath,
        "--label",
        `${task.id} ${task.title}`,
        "--no-focus",
      ]),
      "workspace create",
    );
    workspace = created.workspace.workspace_id;
    pane = created.root_pane.pane_id;
    // `agent start` waits up to 30 s for the agent to be ready for input.
    const started = await herdr(["agent", "start", name, "--kind", harness, "--pane", pane]);
    const info = agentInfoSchema.safeParse(started);
    state = info.success ? info.data.agent.agent_status : "unknown";
  }
  await herdr(["agent", "prompt", name, prompt]);

  recordAgent(engine, task.id, name, {
    label: task.agent?.label ?? name,
    harness: live === null ? harness : (task.agent?.harness ?? harness),
    herdrName: name,
    herdrWorkspace: workspace,
    herdrPane: pane,
    state,
  });
  return { name, workspace, pane, prompt, reused: live !== null };
}

/** One poll round: refreshes the state of every task's herdr agent; an error clears its herdr fields. */
export async function pollAgents(engine: Engine): Promise<void> {
  for (const task of engine.store.tasks.list()) {
    const agent = task.agent;
    const name = agent?.herdrName;
    if (agent === null || name === undefined) continue;
    let state: AgentState | null;
    try {
      state = parseResult(agentInfoSchema, await herdr(["agent", "get", name]), "agent get").agent
        .agent_status;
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
