import { existsSync } from "node:fs";
import {
  CORE_PLUGIN_ID,
  DEFAULT_PRIORITY,
  FctryError,
  backTransition,
  firstAgentStageAtOrBefore,
  formatTaskId,
  forwardTransition,
  freezeHash,
  nextAfterGate,
  nextAfterReview,
  parseSpec,
  reportHash,
  stageOf,
  transitionsFrom,
} from "@fctry/core";
import type {
  Actor,
  FactoryEvent,
  GuardContext,
  Process,
  Project,
  ResolveAction,
  SessionEndReason,
  Task,
  TaskInput,
  TaskStatus,
  Ticket,
  Transition,
} from "@fctry/core";
import { changeKey } from "./git.ts";
import type { Engine, TaskPatch } from "./types.ts";
import { removeWorktree } from "./worktree.ts";

/** A task with its project and its effective process. */
export interface Loaded {
  task: Task;
  project: Project;
  process: Process;
}

export function getProject(engine: Engine, id: string): Project {
  const project = engine.store.projects.get(id);
  if (project === null) throw new FctryError("not_found", `Project ${id} not found`);
  return project;
}

export function load(engine: Engine, id: string): Loaded {
  const task = engine.store.tasks.get(id);
  if (task === null) throw new FctryError("not_found", `Task ${id} not found`);
  const project = getProject(engine, task.project_id);
  return { task, project, process: engine.processes.effective(project.id, task.process_id) };
}

/** The ref the task's change is measured against: its `base_ref`, else the default branch. */
export function baseRefOf(task: Task, project: Project): string {
  return task.base_ref ?? project.defaultBranch;
}

/** The change key of the task's worktree now; null without a worktree on disk. */
export async function currentChangeKey(task: Task, project: Project): Promise<string | null> {
  if (task.worktree_path === null || !existsSync(task.worktree_path)) return null;
  return changeKey(task.worktree_path, baseRefOf(task, project));
}

/** The task's spec parsed; null without one. */
export function parsedSpec(task: Task) {
  return task.spec_md === null ? null : parseSpec(task.spec_md);
}

/**
 * Freezes the proof criteria of a task's valid, unfrozen spec and writes `spec.frozen`; returns
 * the task as it is otherwise. Inside a transaction.
 */
export function freezeSpec(engine: Engine, task: Task, actor: Actor): Task {
  const spec = parsedSpec(task);
  if (task.spec_frozen_hash !== null || spec?.ok !== true) return task;
  const hash = freezeHash(spec.spec.criteriaSection);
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
}

/** A transition guarded by `spec.frozen` freezes a valid spec before its guards are evaluated. */
export function freezeFor(
  engine: Engine,
  loaded: Loaded,
  transition: Transition,
  actor: Actor,
): Loaded {
  if (!transition.guards.includes("spec.frozen") || loaded.task.spec_frozen_hash !== null) {
    return loaded;
  }
  const task = engine.store.transaction(() => freezeSpec(engine, loaded.task, actor));
  return task === loaded.task ? loaded : { ...loaded, task };
}

/** A task status as a sentence reads it: `Task is <label>.` */
export const STATUS_LABELS: Readonly<Record<TaskStatus, string>> = {
  active: "active",
  paused: "paused",
  needs_human: "waiting for a human",
  done: "done",
  cancelled: "cancelled",
};

/** Why a task that needs a human refuses agent work, with where it is resolved. */
export function needsHumanMessage(task: Task): string {
  const reason = (task.needs_human_reason ?? "it was escalated").replace(/\.\s*$/, "");
  return `Task needs a human: ${reason}. It is resolved on its detail page.`;
}

/** Everything a guard reads, loaded once for one transition. */
export async function guardContext(
  engine: Engine,
  { task, project, process }: Loaded,
  transition: Transition,
  actor: Actor,
): Promise<GuardContext> {
  const spec = parsedSpec(task);
  const cls = task.input?.class;
  const correctionRule =
    typeof cls === "string"
      ? (engine.store.corrections.list({ class: cls }).find((row) => row.rule !== null)?.rule ??
        null)
      : null;
  return {
    task,
    project,
    process,
    transition,
    actor,
    spec,
    criteria: task.spec_frozen_hash !== null && spec?.ok === true ? spec.spec.criteria : [],
    changeKey: await currentChangeKey(task, project),
    gate: engine.store.gateRuns.latest(task.id),
    proofs: engine.store.proofs.listByTask(task.id),
    reviews: engine.store.reviews.listByTask(task.id),
    feedback: engine.store.feedback.listByTask(task.id),
    correctionRule,
  };
}

export function evaluate(
  engine: Engine,
  loaded: Loaded,
  transition: Transition,
  actor: Actor,
): Promise<{ ok: boolean; reasons: string[] }> {
  return guardContext(engine, loaded, transition, actor).then((ctx) =>
    engine.guards.evaluate(transition.guards, ctx),
  );
}

/** When the task entered its current stage and the id of the event that says so. */
export function enteredStage(engine: Engine, task: Task): { at: string; eventId: number } {
  const events = engine.store.events.listByTask(task.id);
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "task.stage_changed" && event.data.to === task.stage) {
      return { at: event.ts, eventId: event.id };
    }
  }
  const created = events.find((event) => event.type === "task.created");
  return { at: created?.ts ?? task.created_at, eventId: created?.id ?? 0 };
}

/** The process a task of `kind` gets: the first of that kind for the project, `core/*` first. */
export function defaultProcessRef(engine: Engine, projectId: string, kind: string): string {
  const candidates = engine.processes.list(projectId).filter((info) => info.process.kind === kind);
  const chosen =
    candidates.find((info) => info.pluginId === CORE_PLUGIN_ID) ?? candidates.at(0) ?? null;
  if (chosen === null) {
    throw new FctryError("not_found", `No process of kind ${kind} for project ${projectId}`);
  }
  return chosen.ref;
}

export interface NewTaskFields {
  project: Project;
  processRef: string;
  process: Process;
  title: string;
  ticket: Ticket | null;
  spec: string | null;
  input: TaskInput | null;
  priority: number | null;
  parentTaskId: string | null;
}

/** Inserts a task in its process's first stage and writes `task.created`; call inside a transaction. */
export function insertTask(engine: Engine, fields: NewTaskFields, actor: Actor): Task {
  const first = fields.process.stages[0];
  if (first === undefined) {
    throw new FctryError("conflict", `Process ${fields.processRef} has no stage`);
  }
  const id = formatTaskId(
    fields.process.idPrefix,
    engine.store.meta.nextCounter(fields.process.idPrefix),
  );
  const task = engine.store.tasks.insert({
    id,
    project_id: fields.project.id,
    kind: fields.process.kind,
    process_id: fields.processRef,
    stage: first.id,
    status: "active",
    title: fields.title,
    priority: fields.priority ?? DEFAULT_PRIORITY,
    ticket: fields.ticket,
    input: fields.input,
    spec_md: fields.spec,
    spec_frozen_hash: null,
    spec_frozen_at: null,
    worktree_path: null,
    branch: null,
    base_ref: null,
    pr: null,
    agent: null,
    fix_rounds: 0,
    red_rounds: 0,
    last_red_hash: null,
    needs_human_reason: null,
    parent_task_id: fields.parentTaskId,
    started_at: null,
    finished_at: null,
  });
  engine.emit({
    projectId: task.project_id,
    taskId: task.id,
    type: "task.created",
    actor,
    data: {
      kind: task.kind,
      process: task.process_id,
      stage: task.stage,
      title: task.title,
      parentTaskId: task.parent_task_id,
    },
  });
  return task;
}

/** Ends every open session of a task; call inside a transaction. */
export function endSessions(
  engine: Engine,
  task: Task,
  reason: SessionEndReason,
  actor: Actor,
  role?: "worker" | "reviewer",
): void {
  for (const session of engine.store.sessions.listOpen(task.id, role)) {
    engine.store.sessions.end(session.id, reason);
    engine.emit({
      projectId: task.project_id,
      taskId: task.id,
      type: "session.ended",
      actor,
      data: { sessionId: session.id, reason },
    });
  }
}

/** Writes the task patch and a `task.status_changed` when the status moved; inside a transaction. */
export function updateTask(engine: Engine, before: Task, patch: TaskPatch, actor: Actor): Task {
  const after = engine.store.tasks.update(before.id, patch);
  if (after.status !== before.status) {
    engine.emit({
      projectId: after.project_id,
      taskId: after.id,
      type: "task.status_changed",
      actor,
      data: { from: before.status, to: after.status },
    });
  }
  return after;
}

/** Status `needs_human` with its reason; inside a transaction. */
export function escalate(engine: Engine, task: Task, reason: string, actor: Actor): Task {
  const after = updateTask(
    engine,
    task,
    { status: "needs_human", needs_human_reason: reason },
    actor,
  );
  engine.emit({
    projectId: after.project_id,
    taskId: after.id,
    type: "task.needs_human",
    actor,
    data: { reason },
  });
  return after;
}

/** Refuses agent work on a task that is not active: paused, needs a human, done or cancelled. */
export function refuseStatus(task: Task): void {
  const messages: Partial<Record<TaskStatus, string>> = {
    paused: "Task is paused. Use continue.",
    needs_human: needsHumanMessage(task),
    done: "Task is done.",
    cancelled: "Task is cancelled.",
  };
  const message = messages[task.status];
  if (message !== undefined) throw new FctryError("conflict", message);
}

export interface CommitOptions {
  forced?: boolean;
  /** Further columns to write with the move. */
  patch?: TaskPatch;
}

/**
 * Moves a task along `transition` inside a transaction: the stage, the event, a terminal stage's
 * status `done` and `finished_at`, and the build task a refine approval creates. Refuses when the
 * task moved since it was loaded. Returns the task after the move.
 */
export function commitTransition(
  engine: Engine,
  loaded: Loaded,
  transition: Transition,
  actor: Actor,
  opts: CommitOptions = {},
): Task {
  return engine.store.transaction(() => {
    const current = engine.store.tasks.get(loaded.task.id);
    if (current === null) throw new FctryError("not_found", `Task ${loaded.task.id} not found`);
    if (current.stage !== transition.from) {
      throw new FctryError(
        "conflict",
        `Task ${current.id} moved to ${current.stage} while ${transition.from} to ${transition.to} was checked`,
      );
    }
    const target = stageOf(loaded.process, transition.to);
    if (target === null) {
      throw new FctryError("conflict", `Process has no stage ${transition.to}`);
    }
    const terminal = target.terminal === true;
    const now = new Date().toISOString();
    const patch: TaskPatch = { ...opts.patch, stage: target.id };
    if (terminal) {
      patch.status = "done";
      patch.finished_at = now;
      patch.needs_human_reason = null;
    }
    engine.emit({
      projectId: current.project_id,
      taskId: current.id,
      type: "task.stage_changed",
      actor,
      data: { from: transition.from, to: transition.to, forced: opts.forced === true },
    });
    const after = updateTask(engine, current, patch, actor);
    if (terminal) {
      endSessions(engine, after, "finished", actor);
      if (after.kind === "refine") createBuildFromRefine(engine, loaded.project, after, actor);
    }
    return after;
  });
}

/**
 * An approved refine task's build task: same project, title, ticket and spec, in its first stage,
 * with the approved proof criteria frozen.
 */
function createBuildFromRefine(engine: Engine, project: Project, refine: Task, actor: Actor): Task {
  const processRef = defaultProcessRef(engine, project.id, "build");
  const build = insertTask(
    engine,
    {
      project,
      processRef,
      process: engine.processes.effective(project.id, processRef),
      title: refine.title,
      ticket: refine.ticket,
      spec: refine.spec_md,
      input: null,
      priority: refine.priority,
      parentTaskId: refine.id,
    },
    actor,
  );
  return freezeSpec(engine, build, actor);
}

/** Removes the worktree of a task that finished or was cancelled; a refusal becomes a `task.note`. */
export async function releaseWorktree(engine: Engine, task: Task, actor: Actor): Promise<void> {
  if (task.worktree_path === null || !existsSync(task.worktree_path)) return;
  const project = engine.store.projects.get(task.project_id);
  if (project === null) return;
  const refusal = await removeWorktree(project.repoPath, task.worktree_path);
  if (refusal === null) return;
  engine.emit({
    projectId: task.project_id,
    taskId: task.id,
    type: "task.note",
    actor,
    data: { text: `The worktree ${task.worktree_path} was kept: ${refusal}` },
  });
}

/** Runs what follows a move outside the transaction: a finished task's worktree goes. */
async function afterMove(engine: Engine, after: Task, actor: Actor): Promise<void> {
  if (after.status === "done") await releaseWorktree(engine, after, actor);
}

/** Takes `transition` when its guards pass; returns the task after the move or null. */
export async function tryTransition(
  engine: Engine,
  loaded: Loaded,
  transition: Transition,
  actor: Actor,
  opts: CommitOptions = {},
): Promise<Task | null> {
  const current = freezeFor(engine, loaded, transition, actor);
  const result = await evaluate(engine, current, transition, actor);
  if (!result.ok) return null;
  const after = commitTransition(engine, current, transition, actor, opts);
  await afterMove(engine, after, actor);
  return after;
}

/**
 * The transition `task.advance` takes: with `to` that transition when its guards pass, else the
 * first transition in file order whose guards all pass. `guard_failed` lists every failed reason.
 * A transition guarded by `spec.frozen` freezes a valid spec first; the task as it is then comes
 * back with the transition.
 */
export async function planAdvance(
  engine: Engine,
  loaded: Loaded,
  to: string | undefined,
  actor: Actor,
): Promise<{ transition: Transition; loaded: Loaded }> {
  const { task, process } = loaded;
  const leaving = transitionsFrom(process, task.stage);
  if (to !== undefined) {
    const transition = leaving.find((candidate) => candidate.to === to);
    if (transition === undefined) {
      throw new FctryError(
        "conflict",
        `${process.title} has no transition from ${task.stage} to ${to}.`,
      );
    }
    const current = freezeFor(engine, loaded, transition, actor);
    const result = await evaluate(engine, current, transition, actor);
    if (!result.ok) {
      throw new FctryError(
        "guard_failed",
        `${task.id} cannot move from ${task.stage} to ${to}.`,
        result.reasons,
      );
    }
    return { transition, loaded: current };
  }
  if (leaving.length === 0) {
    throw new FctryError("conflict", `Stage ${task.stage} of ${process.title} has no transition.`);
  }
  const reasons: string[] = [];
  let current = loaded;
  for (const transition of leaving) {
    current = freezeFor(engine, current, transition, actor);
    const result = await evaluate(engine, current, transition, actor);
    if (result.ok) return { transition, loaded: current };
    reasons.push(...result.reasons.map((reason) => `${transition.to}: ${reason}`));
  }
  throw new FctryError("guard_failed", `${task.id} cannot leave ${task.stage}.`, reasons);
}

/**
 * Refuses to hand an agent stage to the gate when the worktree is what the latest, red gate run
 * judged: the run would fail the same way and burn a red round.
 */
async function refuseUnchangedAfterRed(engine: Engine, loaded: Loaded): Promise<void> {
  const { task, project, process } = loaded;
  if (stageOf(process, task.stage)?.driver !== "agent") return;
  const forward = forwardTransition(process, task.stage);
  if (forward === null || stageOf(process, forward.to)?.driver !== "system") return;
  const latest = engine.store.gateRuns.latest(task.id);
  if (latest?.green !== false || latest.changeKey === null) return;
  if (latest.changeKey !== (await currentChangeKey(task, project))) return;
  const failed = latest.checks.filter((check) => check.status === "fail").map((check) => check.id);
  throw new FctryError(
    "guard_failed",
    "Nothing changed since the red gate run; fix the failed checks first",
    failed.length === 0 ? [] : [`The gate run ${latest.id} failed ${failed.join(", ")}.`],
  );
}

/** `task.advance`. */
export async function advance(
  engine: Engine,
  id: string,
  to: string | undefined,
  actor: Actor,
): Promise<{ id: string; from: string; to: string; status: TaskStatus }> {
  const loaded = load(engine, id);
  refuseStatus(loaded.task);
  await refuseUnchangedAfterRed(engine, loaded);
  const planned = await planAdvance(engine, loaded, to, actor);
  const after = commitTransition(engine, planned.loaded, planned.transition, actor);
  await afterMove(engine, after, actor);
  return { id: after.id, from: planned.transition.from, to: after.stage, status: after.status };
}

/** `task.cancel` and `task.resolve cancel`. */
export async function cancelTask(
  engine: Engine,
  id: string,
  note: string | null,
  actor: Actor,
  resolved = false,
): Promise<Task> {
  const after = engine.store.transaction(() => {
    const task = load(engine, id).task;
    if (task.status === "done" || task.status === "cancelled") {
      throw new FctryError("conflict", `Task is ${STATUS_LABELS[task.status]}.`);
    }
    if (resolved) {
      engine.emit({
        projectId: task.project_id,
        taskId: task.id,
        type: "task.resolved",
        actor,
        data: { action: "cancel", note },
      });
    }
    endSessions(engine, task, "cancelled", actor);
    engine.emit({
      projectId: task.project_id,
      taskId: task.id,
      type: "task.cancelled",
      actor,
      data: { note },
    });
    return updateTask(engine, task, { status: "cancelled", needs_human_reason: null }, actor);
  });
  await releaseWorktree(engine, after, actor);
  return after;
}

/**
 * `task.reopen`: a cancelled task is active again in the first stage of its process, with its
 * rounds counted from zero. Its worktree, when it was removed, is added again at the next start.
 */
export function reopenTask(engine: Engine, id: string, actor: Actor): Task {
  return engine.store.transaction(() => {
    const { task, process } = load(engine, id);
    if (task.status !== "cancelled") {
      throw new FctryError(
        "conflict",
        `Task is ${STATUS_LABELS[task.status]}. Only a cancelled task can be reopened.`,
      );
    }
    const first = process.stages[0];
    if (first === undefined) throw new FctryError("conflict", `${process.title} has no stage.`);
    if (first.id !== task.stage) {
      engine.emit({
        projectId: task.project_id,
        taskId: task.id,
        type: "task.stage_changed",
        actor,
        data: { from: task.stage, to: first.id, forced: false },
      });
    }
    engine.emit({
      projectId: task.project_id,
      taskId: task.id,
      type: "task.reopened",
      actor,
      data: { stage: first.id },
    });
    return updateTask(
      engine,
      task,
      {
        status: "active",
        stage: first.id,
        fix_rounds: 0,
        red_rounds: 0,
        last_red_hash: null,
        needs_human_reason: null,
        finished_at: null,
      },
      actor,
    );
  });
}

/** `task.resolve`: a human's answer to a task that needs one. */
export async function resolveTask(
  engine: Engine,
  id: string,
  action: ResolveAction,
  note: string | null,
  actor: Actor,
): Promise<Task> {
  const loaded = load(engine, id);
  const { task, process } = loaded;
  if (task.status !== "needs_human") {
    throw new FctryError("conflict", "Task does not need a human.");
  }
  if (action === "cancel") return cancelTask(engine, id, note, actor, true);
  const resolvedEvent = () =>
    engine.emit({
      projectId: task.project_id,
      taskId: task.id,
      type: "task.resolved",
      actor,
      data: { action, note },
    });
  if (action === "override") {
    const forward = forwardTransition(process, task.stage);
    if (forward === null) {
      throw new FctryError("conflict", `Stage ${task.stage} has no forward transition.`);
    }
    const after = engine.store.transaction(() => {
      resolvedEvent();
      return commitTransition(engine, loaded, forward, actor, {
        forced: true,
        patch: { status: "active", needs_human_reason: null },
      });
    });
    await afterMove(engine, after, actor);
    return after;
  }
  const target = firstAgentStageAtOrBefore(process, task.stage);
  if (target === null) {
    throw new FctryError(
      "conflict",
      `${process.title} has no agent stage at or before ${task.stage}.`,
    );
  }
  return engine.store.transaction(() => {
    resolvedEvent();
    if (note !== null) {
      engine.store.feedback.insert({
        taskId: task.id,
        source: "human",
        body: note,
        file: null,
        line: null,
      });
    }
    if (target.id !== task.stage) {
      engine.emit({
        projectId: task.project_id,
        taskId: task.id,
        type: "task.stage_changed",
        actor,
        data: { from: task.stage, to: target.id, forced: false },
      });
    }
    return updateTask(
      engine,
      task,
      {
        status: "active",
        stage: target.id,
        red_rounds: 0,
        fix_rounds: Math.max(0, process.limits.maxFixRounds - 1),
        needs_human_reason: null,
      },
      actor,
    );
  });
}

/**
 * The `changes-requested` reviews of a task since its last `task.resolved` or `feedback.added`
 * event, counted by event order so reviews in the same millisecond still count right.
 */
export function changesRequestedCount(engine: Engine, taskId: string): number {
  const events = engine.store.events.listByTask(taskId);
  let count = 0;
  for (const event of events) {
    if (event.type === "task.resolved" || event.type === "feedback.added") count = 0;
    else if (event.type === "review.submitted" && event.data.verdict === "changes-requested") {
      count += 1;
    }
  }
  return count;
}

/**
 * After `review.submit`: an approval moves on once its guards hold. Changes requested in a stage
 * that can go back become a fix round, or a human after `maxFixRounds` rounds; in a stage that
 * cannot go back (a pull request review) the task moves on like an approval.
 */
export async function afterReview(
  engine: Engine,
  id: string,
  verdict: "approve" | "changes-requested",
  actor: Actor,
): Promise<void> {
  const loaded = load(engine, id);
  const { task, process } = loaded;
  if (task.status !== "active") return;
  const back = backTransition(process, task.stage);
  if (verdict === "approve" || back === null) {
    const forward = forwardTransition(process, task.stage);
    if (forward !== null) await tryTransition(engine, loaded, forward, actor);
    return;
  }
  const decision = nextAfterReview(changesRequestedCount(engine, task.id), process.limits);
  if (decision.action === "escalate") {
    engine.store.transaction(() => escalate(engine, task, decision.reason, actor));
    return;
  }
  await tryTransition(engine, loaded, back, actor, { patch: { fix_rounds: decision.fixRounds } });
}

/**
 * After `review.resolve`: a task in a review stage whose latest review approves moves on once
 * `review.approved` holds, so an approval given before earlier findings were answered does not
 * stall.
 */
export async function afterFindingResolved(
  engine: Engine,
  id: string,
  actor: Actor,
): Promise<void> {
  const loaded = load(engine, id);
  const { task, process } = loaded;
  if (task.status !== "active" || stageOf(process, task.stage)?.role !== "reviewer") return;
  if (engine.store.reviews.latest(task.id)?.verdict !== "approve") return;
  const forward = forwardTransition(process, task.stage);
  if (forward !== null) await tryTransition(engine, loaded, forward, actor);
}

/** After `feedback.add`: a task in its pull request stage goes back to the agent with fresh rounds. */
export async function afterFeedback(engine: Engine, id: string, actor: Actor): Promise<void> {
  const loaded = load(engine, id);
  const { task, process } = loaded;
  if (task.status !== "active" || stageOf(process, task.stage)?.card !== "pr") return;
  const back = backTransition(process, task.stage);
  if (back === null) return;
  await tryTransition(engine, loaded, back, actor, {
    patch: { fix_rounds: 0, red_rounds: 0, last_red_hash: null },
  });
}

/** After `pr.set` with state `merged`: the transition to the terminal stage, when there is one. */
export async function afterMerged(engine: Engine, id: string, actor: Actor): Promise<void> {
  const loaded = load(engine, id);
  const { task, process } = loaded;
  if (task.status === "done" || task.status === "cancelled") return;
  const toEnd = transitionsFrom(process, task.stage).find(
    (transition) => stageOf(process, transition.to)?.terminal === true,
  );
  if (toEnd !== undefined) await tryTransition(engine, loaded, toEnd, actor);
}

/**
 * A finished gate of a task in a `system` stage: green with passing forward guards advances;
 * anything else goes back to the agent stage with one more red round, and to a human when the
 * rounds run out or the report did not change.
 */
export async function afterGate(
  engine: Engine,
  event: FactoryEvent<"gate.finished">,
): Promise<void> {
  if (event.taskId === null) return;
  const task = engine.store.tasks.get(event.taskId);
  if (task?.status !== "active") return;
  const latest = engine.store.gateRuns.latest(task.id);
  if (latest?.id !== event.data.runId) return;
  const loaded = load(engine, task.id);
  const { process } = loaded;
  if (stageOf(process, task.stage)?.driver !== "system") return;
  const forward = forwardTransition(process, task.stage);
  const back = backTransition(process, task.stage);
  const failedGuards: { id: string; reason: string }[] = [];
  if (event.data.green && forward !== null) {
    const ctx = await guardContext(engine, loaded, forward, "system");
    for (const id of forward.guards) {
      const result = await engine.guards.evaluate([id], ctx);
      if (!result.ok) failedGuards.push({ id, reason: result.reasons.join(" ") });
    }
  }
  const decision = nextAfterGate({
    green: event.data.green,
    failedGuards,
    failedIds: event.data.failed,
    redRounds: task.red_rounds,
    limits: process.limits,
    reportHash: reportHash(latest.report ?? ""),
    lastRedHash: task.last_red_hash,
  });
  if (decision.action === "advance") {
    if (forward === null) return;
    const after = commitTransition(engine, loaded, forward, "system");
    await afterMove(engine, after, "system");
    return;
  }
  const patch: TaskPatch = { red_rounds: decision.redRounds, last_red_hash: decision.lastRedHash };
  engine.store.transaction(() => {
    const moved =
      back === null
        ? updateTask(engine, task, patch, "system")
        : commitTransition(engine, loaded, back, "system", { patch });
    if (decision.escalate !== null) escalate(engine, moved, decision.escalate, "system");
  });
}
