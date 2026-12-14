import type { SessionRole, TaskStatus } from "./enums.ts";
import { reportHash } from "./gate-report.ts";
import { forwardTransition, stageOf } from "./process.ts";
import type { Process, ProcessLimits } from "./schemas/process.ts";
import type { Review } from "./schemas/review.ts";

/** What a `changes-requested` review does: a fix round, or a human. */
export type ReviewDecision =
  { action: "fix"; fixRounds: number } | { action: "escalate"; reason: string };

/**
 * The outcome of the `count`-th `changes-requested` review since the last resolution, reopening
 * or feedback (this one included): up to `maxFixRounds` fix rounds, then a human.
 */
export function nextAfterReview(count: number, limits: ProcessLimits): ReviewDecision {
  if (count <= limits.maxFixRounds) return { action: "fix", fixRounds: count };
  return {
    action: "escalate",
    reason: `Review still requests changes after ${String(count)} review ${count === 1 ? "round" : "rounds"}`,
  };
}

/**
 * The `changes-requested` reviews created after `since` (the last resolution, reopening or
 * feedback; null when there was none): the `count` of `nextAfterReview`.
 */
export function changesRequestedSince(reviews: readonly Review[], since: string | null): number {
  return reviews.filter(
    (review) =>
      review.verdict === "changes-requested" &&
      (since === null || Date.parse(review.createdAt) > Date.parse(since)),
  ).length;
}

export interface GateOutcome {
  green: boolean;
  /** The guards of the forward transition that failed, with their reasons; empty when they pass. */
  failedGuards: readonly { id: string; reason: string }[];
  /** `red_rounds` before this run. */
  redRounds: number;
  limits: ProcessLimits;
  /** `reportHash` of this run's report. */
  reportHash: string;
  /** `last_red_hash` before this run. */
  lastRedHash: string | null;
  /** The failed check ids of this run. */
  failedIds: readonly string[];
}

/** What a finished gate does to a task in a `system` stage. */
export type GateDecision =
  | { action: "advance" }
  | {
      action: "back";
      redRounds: number;
      /** The hash to store as `last_red_hash`. */
      lastRedHash: string;
      /** The `needs_human` reason; null when the task just goes back to its agent. */
      escalate: string | null;
    };

/**
 * A green gate whose forward guards pass advances. Anything else goes back to the agent stage with
 * one more red round, and asks a human when the rounds reach `maxRedRounds` or the outcome equals
 * the previous red one. A red gate is named by its failed checks and compared by its normalised
 * report; a green gate held back by guards is named by the failed guard ids and compared by their
 * reasons.
 */
export function nextAfterGate(outcome: GateOutcome): GateDecision {
  const heldByGuards = outcome.green;
  if (heldByGuards && outcome.failedGuards.length === 0) return { action: "advance" };
  const redRounds = outcome.redRounds + 1;
  const ids = (
    heldByGuards ? outcome.failedGuards.map((guard) => guard.id) : outcome.failedIds
  ).join(", ");
  const hash = heldByGuards
    ? reportHash(outcome.failedGuards.map((guard) => `${guard.id}: ${guard.reason}`).join("\n"))
    : outcome.reportHash;
  let escalate: string | null = null;
  if (redRounds >= outcome.limits.maxRedRounds) {
    escalate = `Gate is still red after ${String(redRounds)} rounds: ${ids}`;
  } else if (hash === outcome.lastRedHash) {
    escalate = `Gate report did not change between rounds: ${ids}`;
  }
  return { action: "back", redRounds, lastRedHash: hash, escalate };
}

/** The prefix of `brief.next` when a task is continued without a handover. */
export const NO_HANDOVER_NEXT = "No handover was left. Inspect the worktree first.";

export interface NextInput {
  process: Process;
  stage: string;
  status: TaskStatus;
  role: SessionRole;
  /** `fix_rounds`: the review round whose findings are being fixed. */
  fixRound: number;
  needsHumanReason: string | null;
  /** Failed check ids of the latest gate when it is red; empty otherwise. */
  failedChecks: readonly string[];
  /** Unresolved findings that must be answered. */
  openFindings: number;
  /** Open feedback items. */
  openFeedback: number;
  /** `task.continue` on an active task: no handover was left. */
  noHandover: boolean;
}

function stageSentence(input: NextInput): string {
  const { process, status } = input;
  if (status === "needs_human") {
    return `Wait for a human: ${input.needsHumanReason ?? "the task needs a decision"}.`;
  }
  if (status === "paused") return "The task is paused. Continue it with task_continue.";
  if (status === "done") return "The task is done. Nothing is left to do.";
  if (status === "cancelled") return "The task is cancelled. Nothing is left to do.";
  const stage = stageOf(process, input.stage);
  if (stage === null) return `Stage ${input.stage} is not part of ${process.title}.`;
  if (stage.terminal === true) return "The task is done. Nothing is left to do.";
  const forward = forwardTransition(process, stage.id);
  const next = forward?.to;
  // A stage left when the pull request merges is not advanced: the merge is reported.
  const then =
    forward?.guards.includes("pr.merged") === true
      ? "; once the pull request is merged, report it with pr_set state merged."
      : next === undefined
        ? "."
        : `, then advance to ${next}.`;
  if (stage.driver === "human") {
    return process.stages[0]?.id === stage.id
      ? "Wait for a human to start this task."
      : `Wait for a human to move the task on from ${stage.title}.`;
  }
  if (stage.driver === "system") return "Wait for the gate with gate_get wait=true.";
  if (stage.role === "reviewer" || input.role === "reviewer") {
    return "Review the change without changing it and submit the findings with review_submit.";
  }
  if (input.failedChecks.length > 0) {
    return `Fix the failed gate checks ${input.failedChecks.join(", ")}${then}`;
  }
  if (input.openFindings > 0 && input.fixRound > 0) {
    return `Fix the findings of review round ${String(input.fixRound)}${then}`;
  }
  if (input.openFeedback > 0) return `Address the open feedback${then}`;
  return `Follow the ${stage.title} skill${then}`;
}

/** `brief.next`: one sentence (two without a handover) on what to do now. */
export function nextSentence(input: NextInput): string {
  const sentence = stageSentence(input);
  return input.noHandover ? `${NO_HANDOVER_NEXT} ${sentence}` : sentence;
}
