import { stageOf, type TaskDetail } from "@fctry/core";
import type { VerdictFill } from "../../components/index.ts";
import { specProblems } from "./actions.ts";
import { ageOf } from "./format.ts";

/** The rules of the verdict bar, in the order they are tried; the first that matches wins. */
export const VERDICT_RULES = [
  "needs_human",
  "cancelled",
  "paused",
  "gate_running",
  "gate_red",
  "ci_failing",
  "spec_invalid",
  "attention",
  "reviewing",
  "terminal",
  "stage",
] as const;
export type VerdictRule = (typeof VERDICT_RULES)[number];

export interface DetailVerdict {
  rule: VerdictRule;
  fill: VerdictFill;
  /** The task waits for the human without a red signal: the bar gets the 4px hold edge. */
  edge: boolean;
  /** The sentence of the bar, without `code`. */
  text: string;
  /** Machine text that ends the sentence (the running check id), set in mono. */
  code: string | null;
  /** The whole sentence is a machine line (`gate: RED (lint, proofs)`). */
  machine: boolean;
  /** Right side of the bar (`fix round 1 of 2`). */
  aside: string | null;
}

function fixRoundAside(task: TaskDetail): string | null {
  if (task.fix_rounds === 0) return null;
  const round = `fix round ${String(task.fix_rounds)}`;
  const limit = task.process.limits.maxFixRounds;
  return task.fix_rounds > limit ? round : `${round} of ${String(limit)}`;
}

/**
 * `Spec: Spec is ready…` and `Ready: Waiting for you in Ready` say the stage twice; a sentence
 * that names the stage stands alone.
 */
function withStage(title: string, sentence: string): string {
  return sentence.toLowerCase().includes(title.toLowerCase()) ? sentence : `${title}: ${sentence}`;
}

/** The verdict bar of a task detail page; `now` is the clock the ages are measured against. */
export function verdictOf(task: TaskDetail, now: number): DetailVerdict {
  const stage = stageOf(task.process, task.stage);
  const base = { edge: false, code: null, machine: false, aside: null };

  if (task.status === "needs_human") {
    return {
      ...base,
      rule: "needs_human",
      fill: "hold",
      text: `Needs you: ${task.needs_human_reason ?? "This task needs a human."}`,
    };
  }
  if (task.status === "cancelled") {
    return {
      ...base,
      rule: "cancelled",
      fill: "neutral",
      text: `Cancelled ${ageOf(task.finished_at ?? task.updated_at, now)} ago in ${stage?.title ?? task.stage}`,
    };
  }
  if (task.status === "paused") {
    const handover = task.handovers[0];
    const by = handover?.by ?? task.agent?.label ?? "an agent";
    return {
      ...base,
      rule: "paused",
      fill: "surface-2",
      text: `Paused ${ageOf(handover?.createdAt ?? task.updated_at, now)} ago by ${by}`,
    };
  }
  if (task.status === "active" && task.attention?.source === "blocked") {
    return { ...base, rule: "attention", fill: "neutral", edge: true, text: task.attention.reason };
  }
  const gate = task.gate;
  if (gate !== null && gate.finishedAt === null) {
    const running =
      gate.checks.find((check) => check.status === "run") ??
      gate.checks.find((check) => check.status === "wait");
    return running === undefined
      ? { ...base, rule: "gate_running", fill: "neutral", text: "Gate running" }
      : {
          ...base,
          rule: "gate_running",
          fill: "neutral",
          text: "Gate running: ",
          code: running.id,
        };
  }
  if (gate !== null && gate.green === false && stage?.driver === "agent") {
    const failed = gate.checks.filter((check) => check.status === "fail").map((check) => check.id);
    return {
      ...base,
      rule: "gate_red",
      fill: "hold",
      text: `gate: RED (${failed.join(", ")})`,
      machine: true,
      aside: fixRoundAside(task),
    };
  }
  const pr = task.pr;
  if (pr?.ci === "failing" && stage?.terminal !== true && task.status === "active") {
    const failing = (pr.checks ?? []).filter((check) => check.state === "failing");
    const text = `Checks failing on pull request #${String(pr.number)}`;
    return failing.length === 0
      ? { ...base, rule: "ci_failing", fill: "hold", text }
      : {
          ...base,
          rule: "ci_failing",
          fill: "hold",
          text: `${text}: `,
          code: failing.map((check) => check.name).join(", "),
        };
  }
  const problems =
    stage?.driver === "human" && task.status === "active" ? specProblems(task) : null;
  if (problems !== null) {
    const first = task.process.stages[0]?.id === task.stage;
    return {
      ...base,
      rule: "spec_invalid",
      fill: "neutral",
      edge: true,
      text: first
        ? "Write a spec with Goal, Scope and Proof criteria before starting."
        : `The spec is not valid yet: ${problems.join("; ")}`,
    };
  }
  if (task.attention !== null && task.status === "active") {
    return {
      ...base,
      rule: "attention",
      fill: "neutral",
      edge: true,
      text: task.attention.reason,
      aside: fixRoundAside(task),
    };
  }
  if (stage?.role === "reviewer") {
    return {
      ...base,
      rule: "reviewing",
      fill: "neutral",
      text: `Review round ${String(task.reviewRound)} of ${String(task.process.limits.maxFixRounds + 1)}`,
    };
  }
  if (stage?.terminal === true) {
    const text =
      stage.id === "merged" && task.finished_at !== null
        ? `Merged ${ageOf(task.finished_at, now)} ago`
        : stage.title;
    return { ...base, rule: "terminal", fill: "go", text };
  }
  return {
    ...base,
    rule: "stage",
    fill: "neutral",
    text: withStage(stage?.title ?? task.stage, task.humanNext),
    aside: fixRoundAside(task),
  };
}
