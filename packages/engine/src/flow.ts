import { existsSync } from "node:fs";
import {
  CORE_PLUGIN_ID,
  DEFAULT_PRIORITY,
  FctryError,
  PROOFS_CHECK_ID,
  backTransition,
  firstAgentStageAtOrBefore,
  formatTaskId,
  forwardTransition,
  freezeHash,
  maintainInputSchema,
  nextAfterGate,
  nextAfterReview,
  overrideTarget,
  parseSpec,
  reportHash,
  reviewInputSchema,
  stageOf,
  transitionsFrom,
} from "@fctry/core";
import type {
  Actor,
  CommandParsedInput,
  FactoryEvent,
  GateRun,
  GuardContext,
  Process,
  Project,
  ResolveAction,
  SessionEndReason,
  Task,
  TaskInput,
  TaskStatus,
  TaskUpdateVia,
  Ticket,
  Transition,
  WorktreeChange,
} from "@fctry/core";
import { changeKey, git, gitOk } from "./git.ts";
import type { Engine, TaskPatch } from "./types.ts";
import { createWorktree, removeWorktree } from "./worktree.ts";
import type { CreatedWorktree } from "./worktree.ts";

/** The `task.updated` name of each task column `task.update` may change. */
const UPDATED_FIELDS = {
  title: "title",
  priority: "priority",
  ticket: "ticket",
  input: "input",
  worktree_path: "worktree.path",
  branch: "worktree.branch",
  base_ref: "worktree.baseRef",
} as const;
type UpdatableColumn = keyof typeof UPDATED_FIELDS;

/** The worktree columns and their `WorktreeChange` field. */
const WORKTREE_COLUMNS = { worktree_path: "path", branch: "branch", base_ref: "baseRef" } as const;

/**
 * Writes the columns of `patch` that differ from `task` and the `task.updated` event naming them,
 * with the old and new value of each changed worktree field; returns the task unchanged when
 * nothing differs. Inside a transaction.
 */
export function updateFields(
  engine: Engine,
  task: Task,
  patch: Pick<TaskPatch, UpdatableColumn>,
  via: TaskUpdateVia,
  actor: Actor,
): Task {
  const changed = (Object.keys(UPDATED_FIELDS) as UpdatableColumn[]).filter(
    (column) =>
      patch[column] !== undefined && JSON.stringify(patch[column]) !== JSON.stringify(task[column]),
  );
  if (changed.length === 0) return task;
  const worktree: WorktreeChange[] = [];
  for (const [column, field] of Object.entries(WORKTREE_COLUMNS) as [
    keyof typeof WORKTREE_COLUMNS,
    WorktreeChange["field"],
  ][]) {
    if (changed.includes(column)) {
      worktree.push({ field, from: task[column], to: patch[column] ?? null });
    }
  }
  const after = engine.store.tasks.update(
    task.id,
    Object.fromEntries(changed.map((column) => [column, patch[column]])),
  );
  engine.emit({
    projectId: task.project_id,
    taskId: task.id,
    type: "task.updated",
    actor,
    data: { fields: changed.map((column) => UPDATED_FIELDS[column]), worktree, via },
  });
  return after;
}

/** `origin/<ref>` when the repository has that remote-tracking ref, else `ref`. */
async function trackingRef(repoPath: string, ref: string): Promise<string> {
  const remote = `origin/${ref}`;
  const found = await git(repoPath, ["rev-parse", "--verify", "--quiet", `${remote}^{commit}`]);
  return found.code === 0 ? remote : ref;
}

/**
 * The branch and base a pull request task's worktree records: the pull request's head, and its
 * base (a maintain task's dependency update targets the default branch). Null for other tasks.
 * fctry sets them, so no agent has to, and none can point the gate at another base.
 */
async function pullRequestRefs(
  task: Task,
  project: Project,
): Promise<{ branch: string; baseRef: string } | null> {
  const review = reviewInputSchema.safeParse(task.input);
  if (review.success) {
    const { headRef, baseRef } = review.data.pr;
    return { branch: headRef, baseRef: await trackingRef(project.repoPath, baseRef) };
  }
  const maintain = maintainInputSchema.safeParse(task.input);
  if (maintain.success) {
    return {
      branch: maintain.data.pr.headRef,
      baseRef: await trackingRef(project.repoPath, project.defaultBranch),
    };
  }
  return null;
}

/**
 * The base ref fctry records for a worktree an agent registers itself: a pull request task's
 * base, else the project's default branch (`origin/<branch>` when that exists). No agent chooses
 * the base the gate measures against.
 */
export async function registeredBaseRef(task: Task, project: Project): Promise<string> {
  return (
    (await pullRequestRefs(task, project))?.baseRef ??
    (await trackingRef(project.repoPath, project.defaultBranch))
  );
}

/** What a start or a launch was decided on: the task's stage, status, hold and last stage entry. */
function sameCourse(engine: Engine, expected: Task, entry: number, current: Task): boolean {
  return (
    current.stage === expected.stage &&
    current.status === expected.status &&
    (current.automation_held === true) === (expected.automation_held === true) &&
    engine.store.events.stageEntryId(current.id) === entry
  );
}

/**
 * The task as it is now, when its stage, status and hold are still those of `expected` and it
 * entered no stage since stage entry `entry` (`events.stageEntryId`); refuses with
 * `MovedMeanwhile` when an override or another change landed while `during` ran. Its own worktree
 * changes do not count.
 */
export function unchangedTask(engine: Engine, expected: Task, entry: number, during: string): Task {
  const current = load(engine, expected.id).task;
  if (!sameCourse(engine, expected, entry, current)) {
    throw new MovedMeanwhile(`Task ${expected.id} changed while ${during}.`);
  }
  return current;
}

const PREPARING = "its worktree was prepared";

/**
 * Creates the worktree a process wants when the task has none, and adds a recorded worktree again
 * when it is gone from disk (a reopened task): on its kept branch, else detached at its base ref.
 * A new worktree is recorded with `task.updated` (`via: "created"`), so the activity shows where
 * it came from. `task.start` and the herdr launch both go through here. Refuses with
 * `MovedMeanwhile` when the task changed while git ran; what this call added for it then goes
 * again (`dropSuperseded`).
 */
export async function ensureWorktree(
  engine: Engine,
  loaded: Loaded,
  actor: Actor,
): Promise<Loaded> {
  const { project, process } = loaded;
  if (process.worktree === "none" || !project.settings.worktrees) return loaded;
  const entry = engine.store.events.stageEntryId(loaded.task.id);
  const task = unchangedTask(engine, loaded.task, entry, PREPARING);
  const path = task.worktree_path;
  if (path !== null) {
    if (existsSync(path)) return { ...loaded, task };
    await gitOk(project.repoPath, ["worktree", "prune"]);
    const pruned = unchangedTask(engine, task, entry, PREPARING);
    // Another launch added it, or someone recorded another worktree, while git pruned.
    if (pruned.worktree_path !== path || existsSync(path)) {
      return ensureWorktree(engine, { ...loaded, task: pruned }, actor);
    }
    const where =
      process.worktree === "detached" || pruned.branch === null
        ? ["--detach", path, pruned.base_ref ?? project.defaultBranch]
        : [path, pruned.branch];
    await gitOk(project.repoPath, ["worktree", "add", ...where]);
    const added = load(engine, task.id).task;
    if (!sameCourse(engine, task, entry, added)) {
      // A closed task's release found nothing to remove. An open one keeps its recorded worktree:
      // another launch may already work in it.
      if (
        (added.status === "done" || added.status === "cancelled") &&
        added.worktree_path === path
      ) {
        await releaseWorktree(engine, added, actor);
      }
      throw new MovedMeanwhile(`Task ${task.id} changed while ${PREPARING}.`);
    }
    engine.emit({
      projectId: task.project_id,
      taskId: task.id,
      type: "task.note",
      actor,
      data: { text: `The worktree ${path} was added again.` },
    });
    return { ...loaded, task: added };
  }
  const refs = process.worktree === "detached" ? await pullRequestRefs(task, project) : null;
  const created = await createWorktree({
    repoPath: project.repoPath,
    defaultBranch: project.defaultBranch,
    taskId: task.id,
    title: task.title,
    mode: process.worktree,
  });
  const fields = {
    worktree_path: created.path,
    branch: refs?.branch ?? created.branch,
    base_ref: refs?.baseRef ?? created.baseRef,
  };
  const recorded = engine.store.transaction(() => {
    const current = load(engine, task.id).task;
    if (!sameCourse(engine, task, entry, current)) return null;
    if (current.worktree_path === created.path) return current;
    if (current.worktree_path !== null) return null;
    return updateFields(engine, current, fields, "created", actor);
  });
  if (recorded !== null) return { ...loaded, task: recorded };
  await dropSuperseded(engine, task.id, project, created, fields, actor);
  // Someone recorded another worktree for the unchanged task: use that one.
  const current = unchangedTask(engine, task, entry, PREPARING);
  return ensureWorktree(engine, { ...loaded, task: current }, actor);
}

/**
 * The worktree `ensureWorktree` created for a task that changed (or got another worktree) while
 * git ran. Nobody else knows it, so it goes with its new branch, unless it holds work: then it is
 * kept with a `task.note`, and recorded when the task has no worktree, so neither the work nor a
 * later start (which would find the path and the branch taken) is lost.
 */
async function dropSuperseded(
  engine: Engine,
  taskId: string,
  project: Project,
  created: CreatedWorktree,
  fields: Pick<TaskPatch, "worktree_path" | "branch" | "base_ref">,
  actor: Actor,
): Promise<void> {
  const ahead = await git(created.path, ["rev-list", "--count", `${created.baseRef}..HEAD`]);
  let refusal =
    ahead.code !== 0
      ? ahead.stderr.trim() || `git rev-list exited ${String(ahead.code)}`
      : ahead.stdout.trim() === "0"
        ? await removeWorktree(project.repoPath, created.path)
        : "it has commits";
  if (refusal === null) {
    if (created.branch === null) return;
    // Never force-delete a branch: a commit may have landed during removal.
    const deleted = await git(project.repoPath, ["branch", "-d", created.branch]);
    if (deleted.code === 0) return;
    refusal = deleted.stderr.trim();
  }
  const reason = refusal;
  engine.store.transaction(() => {
    const task = load(engine, taskId).task;
    // Keep the path on a retained branch too: a future start can add that branch again.
    if (task.worktree_path === null) {
      updateFields(engine, task, fields, "created", actor);
    }
    engine.emit({
      projectId: task.project_id,
      taskId,
      type: "task.note",
      actor,
      data: {
        text: existsSync(created.path)
          ? `The worktree ${created.path} was kept: ${reason}`
          : `The branch ${created.branch ?? ""} was kept: ${reason}`,
      },
    });
  });
}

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
  return { task, project, process: engine.processes.effective(project, task.process_id) };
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

/**
 * Why the green gate run `gate` no longer vouches for the task: a passing proof was removed or the
 * frozen proof criteria changed after it started. Null while it holds, and for a run not green.
 * The run itself stays as it was recorded.
 */
export function staleGreenReason(
  engine: Engine,
  taskId: string,
  gate: GateRun | null,
): string | null {
  if (gate?.green !== true) return null;
  const changed = engine.store.events.changedSinceGate(taskId, gate.id);
  if (!changed.proofs && !changed.criteria) return null;
  const what = changed.criteria
    ? changed.proofs
      ? "Passing proofs were removed and the proof criteria changed"
      : "The proof criteria changed"
    : "A passing proof was removed";
  return `${what} after the green gate run ${gate.id}. Run the gate again: fctry gate run ${taskId}.`;
}

/**
 * Require fresh validation at the gate and when accepting the review that follows it.
 * A standalone review and unrelated transitions in custom processes need no gate.
 */
function reliesOnGate(process: Process, transition: Transition): boolean {
  if (transition.guards.includes("gate.green")) return true;
  return (
    transition.guards.includes("review.approved") &&
    process.transitions.some(
      (entry) => entry.to === transition.from && entry.guards.includes("gate.green"),
    )
  );
}

/**
 * The refusal of a move that needs a gate the task no longer has: the latest green run went stale,
 * or a later run after validation is red or still going. Check the live gate against the worktree
 * independently of whether the review transition also checked `gate.green` on a snapshot. Null
 * when the move does not rely on the gate, or when no gate ever ran (a human moved it past one).
 */
function freshGateRefusal(
  engine: Engine,
  process: Process,
  transition: Transition,
  taskId: string,
  gate: GateRun | null,
  changeKey: string | null,
): string | null {
  if (gate === null || !reliesOnGate(process, transition)) return null;
  if (transition.guards.includes("review.approved")) {
    if (gate.green === null) return `The gate run ${gate.id} is still going; wait for it.`;
    if (!gate.green) {
      const failed = gate.checks
        .filter((check) => check.status === "fail")
        .map((check) => check.id);
      return `The gate run ${gate.id} is red: ${failed.join(", ")}. Send the task back, or fix it and run the gate again: fctry gate run ${taskId}.`;
    }
    if (gate.changeKey !== changeKey) {
      return `The green gate ran on an earlier change. Run the gate again: fctry gate run ${taskId}.`;
    }
  }
  return staleGreenReason(engine, taskId, gate);
}

/** The verdict and, when validation is required, the run the review guards actually checked. */
interface Approval {
  reviewId: string;
  gate: GateRun | null | undefined;
}

function stillCurrent(engine: Engine, id: string, approval: Approval): boolean {
  return (
    engine.store.events.approvalIdHere(id) === approval.reviewId &&
    (approval.gate === undefined || engine.store.gateRuns.latest(id)?.id === approval.gate?.id)
  );
}

export async function evaluate(
  engine: Engine,
  loaded: Loaded,
  transition: Transition,
  actor: Actor,
) {
  const ctx = await guardContext(engine, loaded, transition, actor);
  const { reasons } = await engine.guards.evaluate(transition.guards, ctx);
  const { task, process } = loaded;
  const reviewing = transition.guards.includes("review.approved");
  const latest = ctx.reviews.at(-1);
  let approval: Approval | null = null;
  if (
    reviewing &&
    latest?.verdict === "approve" &&
    stageOf(process, task.stage)?.role === "reviewer"
  ) {
    if (engine.store.events.approvalIdHere(task.id) !== latest.id) {
      reasons.push("A reviewer must approve the change in the current review round.");
    } else {
      approval = {
        reviewId: latest.id,
        gate: reliesOnGate(process, transition) ? ctx.gate : undefined,
      };
    }
  }

  // A newer run has its own completion event. Never use an older guard result for it, even
  // when the transition also has an explicit gate.green guard.
  const gate = reviewing ? engine.store.gateRuns.latest(task.id) : ctx.gate;
  const refusal = freshGateRefusal(engine, process, transition, task.id, gate, ctx.changeKey);
  const replaced = gate?.id !== ctx.gate?.id;
  if (refusal !== null) {
    const reported =
      transition.guards.includes("gate.green") &&
      !replaced &&
      (ctx.gate?.green !== true || ctx.gate.changeKey !== ctx.changeKey);
    if (!reported) reasons.push(refusal);
  } else if (replaced && reliesOnGate(process, transition)) {
    reasons.push("The gate changed while the approval was being checked.");
  }
  return { ok: reasons.length === 0, reasons, approval, refusal };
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
  if (before.automation_held && patch.status !== undefined && patch.status !== "active") {
    patch.automation_held = false;
  }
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
  approval?: Approval | null;
  overrideMode?: "move" | "continue";
  /** Further columns to write with the move. */
  patch?: TaskPatch;
}

/** What happened to a task whose status changed while a move was checked. */
const STATUS_CHANGES: Readonly<Record<TaskStatus, string>> = {
  active: "was made active again",
  paused: "was paused",
  needs_human: "was handed to a human",
  done: "was finished",
  cancelled: "was cancelled",
};

/**
 * `commitTransition`'s refusal when the task's stage or status changed while the move was
 * checked. Automatic moves (`tryTransition`, `afterGate`) take it as "nothing to do".
 */
export class MovedMeanwhile extends FctryError {
  constructor(message: string) {
    super("conflict", message);
  }
}

/**
 * Moves a task along `transition` inside a transaction: the stage, the event, a terminal stage's
 * status `done` and `finished_at`, and the build task a refine approval creates. Refuses with
 * `MovedMeanwhile` when the task's stage or status is no longer the one it was loaded with: a
 * cancel, pause or escalation that landed while the guards ran wins. Returns the task after the
 * move.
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
    const move = `its move from ${transition.from} to ${transition.to} was checked`;
    if (current.stage !== transition.from) {
      throw new MovedMeanwhile(`Task ${current.id} moved to ${current.stage} while ${move}.`);
    }
    if (current.status !== loaded.task.status) {
      throw new MovedMeanwhile(
        `Task ${current.id} ${STATUS_CHANGES[current.status]} while ${move}.`,
      );
    }
    if (current.automation_held !== loaded.task.automation_held) {
      throw new MovedMeanwhile(`Task ${current.id} changed its automation setting while ${move}.`);
    }
    const approval = opts.approval;
    if (
      approval &&
      (!stillCurrent(engine, current.id, approval) ||
        staleGreenReason(engine, current.id, approval.gate ?? null) !== null)
    ) {
      throw new MovedMeanwhile(`Task ${current.id} changed while ${move}.`);
    }
    const target = stageOf(loaded.process, transition.to);
    if (target === null) {
      throw new FctryError("conflict", `Process has no stage ${transition.to}`);
    }
    const terminal = target.terminal === true;
    const now = new Date().toISOString();
    const patch: TaskPatch = { automation_held: false, ...opts.patch, stage: target.id };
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
      data: {
        from: transition.from,
        to: transition.to,
        forced: opts.forced === true,
        ...(opts.overrideMode === undefined ? {} : { override: true }),
      },
    });
    const after = updateTask(engine, current, patch, actor);
    if (terminal) {
      endSessions(engine, after, "finished", actor);
      // A person can move an approved spec back and approve it again.
      if (
        opts.overrideMode !== "move" &&
        after.kind === "refine" &&
        engine.store.tasks.list({ parentTaskId: after.id, kind: "build", limit: 1 }).length === 0
      ) {
        createBuildFromRefine(engine, loaded.project, after, actor);
      }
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
      process: engine.processes.effective(project, processRef),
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

/**
 * Takes `transition` when its guards pass; returns the task after the move, or null when a guard
 * fails or the task changed while they ran (`MovedMeanwhile`).
 */
export async function tryTransition(
  engine: Engine,
  loaded: Loaded,
  transition: Transition,
  actor: Actor,
  opts: CommitOptions = {},
): Promise<Task | null> {
  const current = freezeFor(engine, loaded, transition, actor);
  const { ok, approval, refusal } = await evaluate(engine, current, transition, actor);
  if (!ok) {
    if (approval && refusal !== null) {
      // A rerun in this visit picks up the approval on gate.finished. Only a definitive
      // validation failure needs a human, never an outdated approval on a current green gate.
      const { gate } = approval;
      const { id, stage } = current.task;
      if (gate?.green === null && engine.store.events.gateStartedHere(id, gate.id)) return null;
      engine.store.transaction(() => {
        const task = engine.store.tasks.get(id);
        if (
          task?.status === "active" &&
          !task.automation_held &&
          task.stage === stage &&
          stillCurrent(engine, id, approval)
        ) {
          escalate(engine, task, refusal, actor);
        }
      });
    }
    return null;
  }
  let after: Task;
  try {
    after = commitTransition(engine, current, transition, actor, { ...opts, approval });
  } catch (error) {
    if (error instanceof MovedMeanwhile) return null;
    throw error;
  }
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
): Promise<{ transition: Transition; loaded: Loaded; approval: Approval | null }> {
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
    return { transition, loaded: current, approval: result.approval };
  }
  if (leaving.length === 0) {
    throw new FctryError("conflict", `Stage ${task.stage} of ${process.title} has no transition.`);
  }
  const reasons: string[] = [];
  let current = loaded;
  for (const transition of leaving) {
    current = freezeFor(engine, current, transition, actor);
    const result = await evaluate(engine, current, transition, actor);
    if (result.ok) return { transition, loaded: current, approval: result.approval };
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
  // Proofs failing alone are judged against the criteria: changed criteria are a change to judge.
  if (
    failed.length > 0 &&
    failed.every((id) => id === PROOFS_CHECK_ID) &&
    engine.store.events.changedSinceGate(task.id, latest.id).criteria
  )
    return;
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
  const after = commitTransition(engine, planned.loaded, planned.transition, actor, {
    approval: planned.approval,
  });
  await afterMove(engine, after, actor);
  return { id: after.id, from: planned.transition.from, to: after.stage, status: after.status };
}

/** A human can enter any stage, even from a closed task. No guard is run or marked as passed. */
export async function overrideTask(
  engine: Engine,
  input: CommandParsedInput<"task.override">,
  actor: Actor,
): Promise<Task> {
  const loaded = load(engine, input.id);
  const { task, process } = loaded;
  const { expected, mode = "move" } = input;
  if (
    expected !== undefined &&
    (expected.stage !== task.stage ||
      expected.status !== task.status ||
      expected.automationHeld !== (task.automation_held === true))
  ) {
    throw new FctryError(
      "conflict",
      "This task changed. Reopen Move task and check its new state.",
    );
  }
  const { stage, status } = overrideTarget(process, task.stage, input);
  if (input.handover !== undefined && status !== "paused") {
    throw new FctryError("invalid_input", "Only a paused task can receive a handover.");
  }
  const approve =
    status === "done" && task.kind === "refine" && stageOf(process, stage)?.terminal === true;
  if (mode === "continue" && status !== "active" && !approve) {
    throw new FctryError("invalid_input", "Continue an active task or approve a refine task.");
  }
  const held = status === "active" && mode === "move";
  if (stage === task.stage && status === task.status && held === !!task.automation_held) {
    // A refinement finished with Move only can still create its build without being reopened.
    if (
      approve &&
      mode === "continue" &&
      !engine.store.tasks.list({ parentTaskId: task.id, kind: "build", limit: 1 }).length
    ) {
      engine.store.transaction(() => {
        createBuildFromRefine(engine, loaded.project, task, actor);
        engine.emit({
          projectId: task.project_id,
          taskId: task.id,
          type: "task.overridden",
          actor,
          data: {
            fromStage: stage,
            fromStatus: status,
            stage,
            status,
            mode,
            note: input.note ?? null,
          },
        });
      });
    }
    return task;
  }

  const note = input.note ?? null;
  const context = { projectId: task.project_id, taskId: task.id, actor };
  const after = engine.store.transaction(() => {
    const decision = status === "needs_human" ? (note ?? "A human requested a decision.") : null;
    const target = stageOf(process, stage);
    const entersTerminal = stage !== task.stage && target?.terminal === true;
    const patch: TaskPatch = {
      status,
      automation_held: held,
      finished_at: status === "done" && !entersTerminal ? new Date().toISOString() : null,
      needs_human_reason: decision,
      fix_rounds: 0,
      red_rounds: 0,
      last_red_hash: null,
    };
    if ((task.status === "done" || task.status === "cancelled") && task.pr?.mergeable) {
      patch.pr = { ...task.pr, mergeable: false };
    }

    // Entering a terminal stage already closes sessions in commitTransition.
    if (!entersTerminal) {
      const reason =
        status === "active" || status === "needs_human"
          ? "resolved"
          : status === "done"
            ? "finished"
            : status;
      endSessions(engine, task, reason, actor);
    }
    const moved =
      stage === task.stage
        ? updateTask(engine, task, patch, actor)
        : commitTransition(engine, loaded, { from: task.stage, to: stage, guards: [] }, actor, {
            forced: true,
            overrideMode: mode,
            patch,
          });
    const pause =
      status === "paused"
        ? engine.store.handovers.insert({
            taskId: task.id,
            sessionId: null,
            by: actor,
            body: {
              summary: input.handover ?? `Paused manually in ${target?.title ?? stage}.`,
              done: [],
              next: [],
              openQuestions: [],
              files: [],
            },
            git: null,
          })
        : null;
    // The audit entry owns the visible summary; lifecycle events still drive stats and plugins.
    engine.emit({
      ...context,
      type: "task.overridden",
      data: {
        fromStage: task.stage,
        fromStatus: task.status,
        stage,
        status,
        mode,
        note,
        ...(pause === null ? {} : { handoverId: pause.id }),
      },
    });
    if (task.status === "paused" && status !== "cancelled") {
      const handoverId =
        stage === task.stage ? (engine.store.handovers.latest(task.id)?.id ?? null) : null;
      engine.emit({
        ...context,
        type: "task.continued",
        data: { sessionId: null, handoverId, override: true },
      });
    }
    if (pause !== null) {
      engine.emit({
        ...context,
        type: "task.paused",
        data: { handoverId: pause.id, summary: pause.body.summary, override: true },
      });
    } else if (decision !== null) {
      engine.emit({
        ...context,
        type: "task.needs_human",
        data: { reason: decision, override: true },
      });
    } else if (status === "cancelled") {
      engine.emit({ ...context, type: "task.cancelled", data: { note, override: true } });
    }
    return moved;
  });
  if (status === "done" || status === "cancelled") await releaseWorktree(engine, after, actor);
  return after;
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
        // Cancelled tasks were not being refreshed. Only a new report can restore readiness.
        ...(task.pr?.mergeable === true ? { pr: { ...task.pr, mergeable: false } } : {}),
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
    // A cancel that landed meanwhile wins over the retry.
    const current = load(engine, id).task;
    if (current.status !== "needs_human") {
      throw new FctryError("conflict", "Task does not need a human.");
    }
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
    if (target.id !== current.stage) {
      engine.emit({
        projectId: task.project_id,
        taskId: task.id,
        type: "task.stage_changed",
        actor,
        data: { from: current.stage, to: target.id, forced: false },
      });
    }
    return updateTask(
      engine,
      current,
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

/** The same event-ordered review cycle drives both escalation and the displayed round. */
export function reviewCycle(engine: Engine, task: Task) {
  let changes = 0;
  let submitted = 0;
  let awaiting = false;
  for (const event of engine.store.events.listByTask(task.id)) {
    switch (event.type) {
      case "task.resolved":
      case "task.overridden":
      case "feedback.added":
      case "task.reopened":
        changes = 0;
        submitted = 0;
        break;
      case "review.submitted":
        submitted += 1;
        awaiting = false;
        if (event.data.verdict === "changes-requested") changes += 1;
        break;
      case "task.stage_changed":
        if (event.data.to === task.stage) awaiting = true;
        break;
    }
  }
  return { changes, submitted, awaiting };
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
  if (task.status !== "active" || task.automation_held) return;
  const back = backTransition(process, task.stage);
  if (verdict === "approve" || back === null) {
    const forward = forwardTransition(process, task.stage);
    if (forward !== null) await tryTransition(engine, loaded, forward, actor);
    return;
  }
  const decision = nextAfterReview(reviewCycle(engine, task).changes, process.limits);
  if (decision.action === "escalate") {
    engine.store.transaction(() => {
      // A pause or cancel that landed meanwhile wins over the escalation.
      const current = load(engine, id).task;
      if (current.status === "active" && current.stage === task.stage) {
        escalate(engine, current, decision.reason, actor);
      }
    });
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
  if (
    task.status !== "active" ||
    task.automation_held ||
    stageOf(process, task.stage)?.role !== "reviewer"
  )
    return;
  if (engine.store.events.approvalIdHere(task.id) === null) return;
  const forward = forwardTransition(process, task.stage);
  if (forward !== null) await tryTransition(engine, loaded, forward, actor);
}

/** After `feedback.add`: a task in its pull request stage goes back to the agent with fresh rounds. */
export async function afterFeedback(engine: Engine, id: string, actor: Actor): Promise<void> {
  const loaded = load(engine, id);
  const { task, process } = loaded;
  if (
    task.status !== "active" ||
    task.automation_held ||
    stageOf(process, task.stage)?.card !== "pr"
  )
    return;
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
  if (task.status !== "active" || task.automation_held) return;
  const toEnd = transitionsFrom(process, task.stage).find(
    (transition) => stageOf(process, transition.to)?.terminal === true,
  );
  if (toEnd !== undefined) await tryTransition(engine, loaded, toEnd, actor);
}

/**
 * A finished gate settles validation or unblocks an approval waiting for a rerun in review.
 */
export async function afterGate(
  engine: Engine,
  event: FactoryEvent<"gate.finished">,
): Promise<void> {
  if (event.taskId === null) return;
  await settleGate(engine, event.taskId, event.data.runId);
}

/**
 * Applies only the latest finished gate of this visit. A task paused, cancelled or escalated
 * meanwhile is left alone. Continuing a system stage can settle its run again.
 */
export async function settleGate(engine: Engine, taskId: string, runId: string): Promise<void> {
  const task = engine.store.tasks.get(taskId);
  if (task?.status !== "active" || task.automation_held) return;
  const latest = engine.store.gateRuns.latest(task.id);
  if (
    latest?.id !== runId ||
    latest.green === null ||
    !engine.store.events.gateStartedHere(taskId, runId)
  )
    return;
  const loaded = load(engine, task.id);
  const { process } = loaded;
  const stage = stageOf(process, task.stage);
  const forward = forwardTransition(process, task.stage);
  if (stage?.driver !== "system") {
    if (
      stage?.role !== "reviewer" ||
      !forward?.guards.includes("review.approved") ||
      !reliesOnGate(process, forward)
    )
      return;
    if (engine.store.events.approvalIdHere(taskId) !== null) {
      await tryTransition(engine, loaded, forward, "system");
    }
    return;
  }
  // The gate module runs the system stage again for a green run that went stale.
  if (staleGreenReason(engine, taskId, latest) !== null) return;
  const back = backTransition(process, task.stage);
  const failedGuards: { id: string; reason: string }[] = [];
  if (latest.green && forward !== null) {
    const ctx = await guardContext(engine, loaded, forward, "system");
    for (const id of forward.guards) {
      const result = await engine.guards.evaluate([id], ctx);
      if (!result.ok) failedGuards.push({ id, reason: result.reasons.join(" ") });
    }
  }
  const decision = nextAfterGate({
    green: latest.green,
    failedGuards,
    failedIds: latest.checks.filter((check) => check.status === "fail").map((check) => check.id),
    redRounds: task.red_rounds,
    limits: process.limits,
    reportHash: reportHash(latest.report ?? ""),
    lastRedHash: task.last_red_hash,
  });
  const patch: TaskPatch = {};
  if (decision.action === "back") {
    patch.red_rounds = decision.redRounds;
    patch.last_red_hash = decision.lastRedHash;
  }
  let after: Task | null;
  try {
    after = engine.store.transaction(() => {
      if (!engine.store.events.gateStartedHere(taskId, runId)) return null;
      if (decision.action === "advance") {
        // A proof removed or the criteria changed while the guards ran.
        if (staleGreenReason(engine, taskId, latest) !== null) return null;
        return forward === null ? null : commitTransition(engine, loaded, forward, "system");
      }
      let moved: Task;
      if (back === null) {
        const current = load(engine, task.id).task;
        if (current.status !== "active" || current.stage !== task.stage) return null;
        moved = updateTask(engine, current, patch, "system");
      } else {
        moved = commitTransition(engine, loaded, back, "system", { patch });
      }
      return decision.escalate === null
        ? moved
        : escalate(engine, moved, decision.escalate, "system");
    });
  } catch (error) {
    if (error instanceof MovedMeanwhile) return;
    throw error;
  }
  if (after !== null) await afterMove(engine, after, "system");
}
