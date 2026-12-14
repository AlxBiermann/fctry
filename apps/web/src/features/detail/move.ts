import {
  stageOf,
  terminalStage,
  type Process,
  type Stage,
  type TaskDetail,
  type TaskStatus,
} from "@fctry/core";
import { statusWord } from "./format.ts";

/** `move` only sets stage and status; `continue` lets fctry carry on as if the task arrived there. */
export type MoveMode = "move" | "continue";

/** Where a human moves a task. */
export interface MoveTarget {
  stage: string;
  status: TaskStatus;
}

/** The state a move was chosen against; the daemon refuses the move once the task left it. */
export interface MoveSnapshot {
  stage: string;
  status: TaskStatus;
  automationHeld: boolean;
}

/** One `task.override` call without the task id. */
export interface MoveRequest extends MoveTarget {
  mode: MoveMode;
  /** Kept in the activity; for `needs_human` also the reason under `Needs you`. */
  note: string | null;
  /** The summary of the handover a paused task gets; only sent for `paused`. */
  handover: string | null;
  expected: MoveSnapshot;
}

export function snapshotOf(task: TaskDetail): MoveSnapshot {
  return { stage: task.stage, status: task.status, automationHeld: task.automation_held === true };
}

export function sameSnapshot(a: MoveSnapshot, b: MoveSnapshot): boolean {
  return a.stage === b.stage && a.status === b.status && a.automationHeld === b.automationHeld;
}

/** An active task whose stage starts nothing on its own until a human resumes it. */
export function isHeld(task: Pick<TaskDetail, "status" | "automation_held">): boolean {
  return task.status === "active" && task.automation_held === true;
}

export function stageTitle(process: Process, id: string): string {
  return stageOf(process, id)?.title ?? id;
}

/** A done task sits in a final stage and only there, when the process has one. */
function fits(process: Process, stage: Stage, status: TaskStatus): boolean {
  if (terminalStage(process) === null) return true;
  return (stage.terminal === true) === (status === "done");
}

/** Some stage of the process can hold a task with `status`. */
export function statusAllowed(process: Process, status: TaskStatus): boolean {
  return process.stages.some((stage) => fits(process, stage, status));
}

/**
 * The target after the human changed its stage or its status. The other half is kept when it
 * fits, else corrected; the correction says what changed and why.
 */
export function retarget(
  process: Process,
  target: MoveTarget,
  change: { stage: string } | { status: TaskStatus },
): { target: MoveTarget; correction: string | null } {
  if ("stage" in change) {
    const stage = stageOf(process, change.stage);
    if (stage === null || fits(process, stage, target.status)) {
      return { target: { ...target, stage: change.stage }, correction: null };
    }
    return stage.terminal === true
      ? {
          target: { stage: stage.id, status: "done" },
          correction: `Status changed to done: ${stage.title} is a final stage.`,
        }
      : {
          target: { stage: stage.id, status: "active" },
          correction: "Status changed to active: only a final stage can be done.",
        };
  }
  const status = change.status;
  const stage = stageOf(process, target.stage);
  if (stage === null || fits(process, stage, status)) {
    return { target: { ...target, status }, correction: null };
  }
  const next =
    status === "done"
      ? terminalStage(process)
      : (process.stages.find((candidate) => candidate.terminal !== true) ?? null);
  if (next === null) return { target, correction: null };
  return {
    target: { stage: next.id, status },
    correction:
      status === "done"
        ? `Stage changed to ${next.title}: a done task sits in a final stage.`
        : `Stage changed to ${next.title}: only a done task sits in a final stage.`,
  };
}

/** Why `Move and continue` is not available for the target; null when it is. */
export function continueBlock(task: TaskDetail, target: MoveTarget): string | null {
  const stage = stageOf(task.process, target.stage);
  const final = stage?.terminal === true;
  if (target.status === "active" && !final) return null;
  if (task.kind === "refine" && target.status === "done" && final) {
    const build = task.children[0];
    return build === undefined ? null : `Its build task ${build.id} already exists.`;
  }
  switch (target.status) {
    case "paused":
      return "A paused task waits until someone continues it.";
    case "needs_human":
      return "A task that needs a human waits for a decision.";
    case "cancelled":
      return "A cancelled task does not continue.";
    case "done":
    case "active":
      return "A finished task has nothing to continue.";
  }
}

/** Why the move cannot be confirmed as chosen; null when it can. */
export function confirmBlock(task: TaskDetail, target: MoveTarget, mode: MoveMode): string | null {
  const title = stageTitle(task.process, target.stage);
  const same = target.stage === task.stage && target.status === task.status;
  if (mode === "continue") {
    const block = continueBlock(task, target);
    if (block !== null) return block;
    if (same && target.status === "active" && !isHeld(task)) {
      return `${title} is not held, so there is nothing to resume. Choose another stage, or Move only.`;
    }
    return null;
  }
  if (!same) return null;
  const held = isHeld(task) ? ", held" : "";
  return `${task.id} is already in ${title} (${statusWord(target.status)}${held}). Choose another stage or status.`;
}

/** The confirm button: the target it moves to, and whether fctry carries on there. */
export function confirmLabel(task: TaskDetail, target: MoveTarget, mode: MoveMode): string {
  const title = stageTitle(task.process, target.stage);
  if (mode === "move") return `Move to ${title} (${statusWord(target.status)})`;
  if (target.stage === task.stage && target.status === task.status) {
    return target.status === "done" ? "Create the build task" : `Resume ${title}`;
  }
  return `Move to ${title} and continue`;
}

/** What the move does, one sentence per effect, for the target and mode chosen. */
export function consequences(task: TaskDetail, target: MoveTarget, mode: MoveMode): string[] {
  const stage = stageOf(task.process, target.stage);
  const title = stage?.title ?? target.stage;
  const effects: string[] = [];
  switch (target.status) {
    case "active":
      if (mode === "move") {
        effects.push(
          `fctry holds the task in ${title}: no agent starts, no gate runs and nothing moves it on until you resume it.`,
        );
      } else if (stage?.driver === "agent") {
        effects.push(
          `An agent starts in ${title} if your agent settings start one on their own; otherwise start it from this page.`,
        );
      } else if (stage?.driver === "system") {
        effects.push(`The gate runs in ${title}.`);
      } else {
        effects.push(`The task waits in ${title} for a person.`);
      }
      break;
    case "paused":
      effects.push(`The task is paused in ${title} with a handover for the next agent.`);
      break;
    case "needs_human":
      effects.push(`The task shows under Needs you in ${title}.`);
      break;
    case "done":
      effects.push(`The task is finished in ${title}.`);
      break;
    case "cancelled":
      effects.push(
        `The task is cancelled in ${title}. Reopen task brings it back to its first stage.`,
      );
      break;
  }
  if (task.kind === "refine" && target.status === "done" && stage?.terminal === true) {
    const build = task.children[0];
    if (build !== undefined) effects.push(`Its build task ${build.id} stays as it is.`);
    else if (mode === "continue") effects.push("A build task is created from the approved spec.");
    else effects.push("No build task is created; Move and continue creates one.");
  }
  if (task.status === "needs_human" && target.status !== "needs_human") {
    effects.push("The current request for a decision is cleared.");
  }
  const open = task.sessions.filter((session) => session.endedAt === null).length;
  if (open === 1) effects.push("The open agent session ends.");
  else if (open > 1) effects.push(`The ${String(open)} open agent sessions end.`);
  effects.push("Review and gate rounds count from zero.");
  if ((target.status === "done" || target.status === "cancelled") && task.worktree_path !== null) {
    effects.push("Its worktree is removed if it has no uncommitted changes; the branch stays.");
  }
  return effects;
}
