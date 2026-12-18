import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { FctryError, agentStage, isHuman, stageOf } from "@fctry/core";
import type { AgentRef, Actor, Brief, Handover, SessionRole, Task } from "@fctry/core";
import {
  STATUS_LABELS,
  commitTransition,
  endSessions,
  ensureWorktree,
  load,
  needsHumanMessage,
  planAdvance,
  refuseStatus,
  unchangedTask,
  updateTask,
} from "../../flow.ts";
import type { Loaded } from "../../flow.ts";
import { currentBranch, head, isDirty } from "../../git.ts";
import type { Engine, Handler, TaskPatch } from "../../types.ts";
import { buildBrief } from "./brief.ts";
import { handle } from "./handle.ts";

/** A human resuming a gate or decision is not a worker picking up its handover. */
export function continueWithoutAgent(
  engine: Engine,
  id: string,
  actor: Actor,
  pausedStage?: string,
): boolean {
  const { task, process } = load(engine, id);
  if (pausedStage !== undefined && (task.status !== "paused" || task.stage !== pausedStage)) {
    throw new FctryError("conflict", `Task ${id} is no longer paused in ${pausedStage}.`);
  }
  if (task.status !== "paused" || agentStage(process, task) !== null) return false;
  const driver = stageOf(process, task.stage)?.driver;
  if (driver !== "system" && driver !== "human") return false;
  engine.store.transaction(() => {
    updateTask(engine, task, { status: "active" }, actor);
    engine.emit({
      projectId: task.project_id,
      taskId: task.id,
      type: "task.continued",
      actor,
      data: { sessionId: null, handoverId: engine.store.handovers.latest(id)?.id ?? null },
    });
  });
  return true;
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
  // Starting or continuing by hand is the intent to work: a held stage runs again.
  if (task.automation_held === true) patch.automation_held = false;
  if (agent !== undefined) {
    // A manually started replacement must not inherit the previous runtime's identity.
    patch.agent =
      task.agent?.runId !== undefined || task.agent?.herdrName !== undefined
        ? { ...task.agent, ...agent }
        : agent;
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
    refuseStatus(loaded.task);
    // An override while guards or git run wins: this start then opens no session.
    const starting = "it was started";
    let entry = engine.store.events.stageEntryId(input.id);
    const stage = stageOf(loaded.process, loaded.task.stage);
    const leavesFirst =
      stage?.driver === "human" && loaded.process.stages[0]?.id === loaded.task.stage;
    if (leavesFirst) {
      const planned = await planAdvance(engine, loaded, undefined, actor);
      unchangedTask(engine, loaded.task, entry, starting);
      loaded = await ensureWorktree(engine, planned.loaded, actor);
      unchangedTask(engine, loaded.task, entry, starting);
      const moved = commitTransition(engine, loaded, planned.transition, actor, {
        approval: planned.approval,
      });
      // The start's own move is not a change that supersedes it.
      entry = engine.store.events.stageEntryId(input.id);
      loaded = { ...loaded, task: moved };
    } else {
      loaded = await ensureWorktree(engine, loaded, actor);
    }
    const role = roleFor(loaded, input.role);
    const expected = loaded.task;
    const opened = engine.store.transaction(() => {
      const current = unchangedTask(engine, expected, entry, starting);
      const result = openSession(engine, current, role, input.agent, input.cwd, actor);
      engine.emit({
        projectId: result.task.project_id,
        taskId: result.task.id,
        type: "task.started",
        actor,
        data: { sessionId: result.sessionId, role },
      });
      return { ...result, handover: engine.store.handovers.consumeDeferred(result.task.id) };
    });
    return buildBrief(
      engine,
      { ...loaded, task: opened.task },
      role,
      opened.sessionId,
      opened.handover,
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
        `Task is ${STATUS_LABELS[task.status]}. Only an active task can be paused.`,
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
          `Task is ${STATUS_LABELS[current.status]}. Only an active task can be paused.`,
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
          ? needsHumanMessage(task)
          : `Task is ${STATUS_LABELS[task.status]}.`,
      );
    }
    const role = roleFor(loaded, input.role);
    const wasPaused = task.status === "paused";
    const result = engine.store.transaction(() => {
      let handover: Handover | null;
      let current = task;
      if (wasPaused) {
        const latest = engine.store.handovers.latest(task.id);
        handover = latest === null ? null : engine.store.handovers.consume(latest.id);
        current = updateTask(engine, current, { status: "active" }, actor);
      } else {
        handover = engine.store.handovers.consumeDeferred(task.id);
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
      !wasPaused && result.handover === null,
    );
  }),
];
