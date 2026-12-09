import { stageOf, type TaskDetail } from "@fctry/core";
import type { VerdictFill } from "../../components/index.ts";
import { ageOf } from "./format.ts";

/** The rules of the verdict bar, in the order they are tried; the first that matches wins. */
export const VERDICT_RULES = [
  "needs_human",
  "paused",
  "gate_running",
  "gate_red",
  "reviewing",
  "terminal",
  "stage",
] as const;
export type VerdictRule = (typeof VERDICT_RULES)[number];

export interface DetailVerdict {
  rule: VerdictRule;
  fill: VerdictFill;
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
  return task.fix_rounds > 0
    ? `fix round ${String(task.fix_rounds)} of ${String(task.process.limits.maxFixRounds)}`
    : null;
}

/** The verdict bar of a task detail page; `now` is the clock the ages are measured against. */
export function verdictOf(task: TaskDetail, now: number): DetailVerdict {
  const stage = stageOf(task.process, task.stage);
  const base = { code: null, machine: false, aside: null };

  if (task.status === "needs_human") {
    return {
      ...base,
      rule: "needs_human",
      fill: "hold",
      text: `Needs you: ${task.needs_human_reason ?? "This task needs a human."}`,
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
    text: `${stage?.title ?? task.stage}: ${task.humanNext}`,
    aside: fixRoundAside(task),
  };
}
