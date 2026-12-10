import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { FctryError, freezeHash, isHuman, stageOf } from "@fctry/core";
import type { Actor, AgentRef, Brief, Handover, SessionRole, Task } from "@fctry/core";
import {
  commitTransition,
  endSessions,
  load,
  parsedSpec,
  planAdvance,
  updateTask,
} from "../../flow.ts";
import type { Loaded } from "../../flow.ts";
import { currentBranch, head, isDirty } from "../../git.ts";
import type { Engine, Handler, TaskPatch } from "../../types.ts";
import { createWorktree } from "../../worktree.ts";
import { buildBrief } from "./brief.ts";
import { handle } from "./handle.ts";

function refuseClosed(task: Task): void {
  if (task.status === "done") throw new FctryError("conflict", "Task is done.");
  if (task.status === "cancelled") throw new FctryError("conflict", "Task is cancelled.");
}

/** Freezes a valid, unfrozen spec of a task about to leave a stage guarded by `spec.frozen`. */
function freezeOnStart(engine: Engine, loaded: Loaded, actor: Actor): Loaded {
  const { task } = loaded;
  const spec = parsedSpec(task);
  if (task.spec_frozen_hash !== null || spec?.ok !== true) return loaded;
  const hash = freezeHash(spec.spec.criteriaSection);
  const frozen = engine.store.transaction(() => {
    const after = engine.store.tasks.update(task.id, {
      spec_frozen_hash: hash,
      spec_frozen_at: new Date().toISOString(),
    });
    engine.emit({
      projectId: task.project_id,
      taskId: task.id,
      type: "spec.frozen",
      actor,
      data: { hash },
    });
    return after;
  });
  return { ...loaded, task: frozen };
}

/** Creates the worktree a process wants when the task has none; records it on the task. */
async function ensureWorktree(engine: Engine, loaded: Loaded): Promise<Loaded> {
  const { task, project, process } = loaded;
  if (process.worktree === "none" || !project.settings.worktrees || task.worktree_path !== null) {
    return loaded;
  }
  const created = await createWorktree({
    repoPath: project.repoPath,
    defaultBranch: project.defaultBranch,
    taskId: task.id,
    title: task.title,
    mode: process.worktree,
  });
  const after = engine.store.tasks.update(task.id, {
    worktree_path: created.path,
    branch: created.branch,
    base_ref: created.baseRef,
  });
  return { ...loaded, task: after };
}

/**
 * Opens a session of `role`, ending any open one of the same role (`replaced`); records the agent
 * on the task. Inside a transaction.
 */
function openSession(
  engine: Engine,
  task: Task,
  role: SessionRole,
  agent: AgentRef | undefined,
  cwd: string | undefined,
  actor: Actor,
): { task: Task; sessionId: string } {
  endSessions(engine, task, "replaced", actor, role);
  const session = engine.store.sessions.insert({
    taskId: task.id,
    role,
    agentLabel: agent?.label ?? null,
    harness: agent?.harness ?? null,
    cwd: cwd ?? null,
  });
  engine.emit({
    projectId: task.project_id,
    taskId: task.id,
    type: "session.started",
    actor,
    data: { sessionId: session.id, role, agentLabel: session.agentLabel },
  });
  const patch: TaskPatch = {};
  if (task.started_at === null) patch.started_at = session.startedAt;
  if (agent !== undefined) {
    patch.agent = { ...task.agent, label: agent.label, harness: agent.harness };
  }
  const after = Object.keys(patch).length === 0 ? task : engine.store.tasks.update(task.id, patch);
  return { task: after, sessionId: session.id };
}

function roleFor(loaded: Loaded, role: SessionRole | undefined): SessionRole {
  return role ?? stageOf(loaded.process, loaded.task.stage)?.role ?? "worker";
}

/** The session named in a pause, else the newest open one; null when there is none. */
function pausingSession(engine: Engine, task: Task, sessionId: string | undefined) {
  if (sessionId !== undefined) {
    const session = engine.store.sessions.get(sessionId);
    if (session?.taskId === task.id) return session;
  }
  return engine.store.sessions.listOpen(task.id).at(-1) ?? null;
}

/**
 * The task whose worktree holds `cwd`. Worktree paths are stored with symlinks resolved (macOS
 * `/var` is `/private/var`), so `cwd` is resolved the same way; a path as stored by
 * `task.update` is tried as given too.
 */
function taskForDirectory(engine: Engine, cwd: string): Task | null {
  let real: string;
  try {
    real = realpathSync.native(cwd);
  } catch {
    real = resolve(cwd);
  }
  return engine.store.tasks.findByWorktree(real) ?? engine.store.tasks.findByWorktree(cwd);
}

export const sessionHandlers: [string, Handler][] = [
  handle("task.start", async (input, { engine, actor }): Promise<Brief> => {
    let loaded = load(engine, input.id);
    refuseClosed(loaded.task);
    if (loaded.task.status === "paused") {
      throw new FctryError("conflict", "Task is paused. Use continue.");
    }
    const stage = stageOf(loaded.process, loaded.task.stage);
    const leavesFirst =
      stage?.driver === "human" && loaded.process.stages[0]?.id === loaded.task.stage;
    if (leavesFirst) {
      loaded = freezeOnStart(engine, loaded, actor);
      const transition = await planAdvance(engine, loaded, undefined, actor);
      loaded = await ensureWorktree(engine, loaded);
      const moved = commitTransition(engine, loaded, transition, actor);
      loaded = { ...loaded, task: moved };
    } else {
      loaded = await ensureWorktree(engine, loaded);
    }
    const role = roleFor(loaded, input.role);
    const opened = engine.store.transaction(() => {
      const result = openSession(engine, loaded.task, role, input.agent, input.cwd, actor);
      engine.emit({
        projectId: result.task.project_id,
        taskId: result.task.id,
        type: "task.started",
        actor,
        data: { sessionId: result.sessionId, role },
      });
      return result;
    });
    return buildBrief(
      engine,
      { ...loaded, task: opened.task },
      role,
      opened.sessionId,
      null,
      false,
    );
  }),
  handle("task.pause", async (input, { engine, actor }) => {
    let task: Task | null = null;
    if (input.id !== undefined) task = load(engine, input.id).task;
    else if (input.cwd !== undefined) task = taskForDirectory(engine, input.cwd);
    else if (input.sessionId !== undefined) {
      const session = engine.store.sessions.get(input.sessionId);
      task = session === null ? null : engine.store.tasks.get(session.taskId);
    }
    if (task === null) {
      throw new FctryError("not_found", "No task for this directory. Pass the task id.");
    }
    if (task.status !== "active") {
      throw new FctryError(
        "conflict",
        `Task is ${task.status.replace("_", " ")}. Only an active task can be paused.`,
      );
    }
    const worktree = task.worktree_path;
    const git =
      worktree === null
        ? null
        : {
            branch: await currentBranch(worktree),
            head: await head(worktree),
            dirty: await isDirty(worktree),
          };
    const paused = task;
    return engine.store.transaction(() => {
      const current = load(engine, paused.id).task;
      if (current.status !== "active") {
        throw new FctryError(
          "conflict",
          `Task is ${current.status}. Only an active task can be paused.`,
        );
      }
      const session = pausingSession(engine, current, input.sessionId);
      const handover = engine.store.handovers.insert({
        taskId: current.id,
        sessionId: session?.id ?? null,
        by: isHuman(actor) ? actor : (session?.agentLabel ?? actor),
        body: input.handover,
        git,
      });
      endSessions(engine, current, "paused", actor);
      engine.emit({
        projectId: current.project_id,
        taskId: current.id,
        type: "task.paused",
        actor,
        data: { handoverId: handover.id, summary: input.handover.summary },
      });
      const after = updateTask(engine, current, { status: "paused" }, actor);
      return { id: after.id, status: after.status, handoverId: handover.id };
    });
  }),
  handle("task.continue", async (input, { engine, actor }): Promise<Brief> => {
    const loaded = load(engine, input.id);
    const { task } = loaded;
    if (task.status !== "paused" && task.status !== "active") {
      throw new FctryError(
        "conflict",
        task.status === "needs_human"
          ? "Task needs a human. Resolve it first."
          : `Task is ${task.status}.`,
      );
    }
    const role = roleFor(loaded, input.role);
    const wasPaused = task.status === "paused";
    const result = engine.store.transaction(() => {
      let handover: Handover | null = null;
      let current = task;
      if (wasPaused) {
        const latest = engine.store.handovers.latest(task.id);
        handover = latest === null ? null : engine.store.handovers.consume(latest.id);
        current = updateTask(engine, current, { status: "active" }, actor);
      }
      const opened = openSession(engine, current, role, input.agent, undefined, actor);
      engine.emit({
        projectId: current.project_id,
        taskId: current.id,
        type: "task.continued",
        actor,
        data: { sessionId: opened.sessionId, handoverId: handover?.id ?? null },
      });
      return { ...opened, handover };
    });
    return buildBrief(
      engine,
      { ...loaded, task: result.task },
      role,
      result.sessionId,
      result.handover,
      !wasPaused,
    );
  }),
];
