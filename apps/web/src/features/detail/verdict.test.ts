import type { GateRun, TaskDetail } from "@fctry/core";
import { describe, expect, it } from "vitest";
import { DETAIL_FIXTURES, FIXTURE_NOW } from "./fixtures.ts";
import { verdictOf } from "./verdict.ts";

function fixture(id: string): TaskDetail {
  const found = DETAIL_FIXTURES.find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`no fixture ${id}`);
  return found.task;
}

const HOUR = 3_600_000;

function runningGate(task: TaskDetail): GateRun {
  return {
    id: "g-running",
    taskId: task.id,
    trigger: "stage",
    startedAt: new Date(FIXTURE_NOW - 60_000).toISOString(),
    finishedAt: null,
    changeKey: null,
    head: null,
    configSha: null,
    green: null,
    checks: [
      { id: "typecheck", status: "pass", lines: [], fix: null, reason: null, durationMs: 10 },
      { id: "lint", status: "run", lines: [], fix: null, reason: null, durationMs: null },
      { id: "test", status: "wait", lines: [], fix: null, reason: null, durationMs: null },
    ],
    report: null,
  };
}

function redGate(task: TaskDetail): GateRun {
  return {
    ...runningGate(task),
    id: "g-red",
    finishedAt: new Date(FIXTURE_NOW - 30_000).toISOString(),
    green: false,
    checks: [
      { id: "typecheck", status: "pass", lines: [], fix: null, reason: null, durationMs: 10 },
      {
        id: "lint",
        status: "fail",
        lines: ["x"],
        fix: "pnpm lint --fix",
        reason: null,
        durationMs: 10,
      },
      { id: "proofs", status: "fail", lines: ["y"], fix: null, reason: null, durationMs: 10 },
    ],
    report: "gate: RED (lint, proofs)",
  };
}

describe("verdictOf", () => {
  it("needs a human first, over a pause, a running gate and a red gate", () => {
    const base = fixture("needs-human");
    const task: TaskDetail = {
      ...base,
      stage: "building",
      handovers: fixture("paused").handovers,
      gate: runningGate(base),
    };
    expect(verdictOf(task, FIXTURE_NOW)).toMatchObject({
      rule: "needs_human",
      fill: "hold",
      text: "Needs you: Review still requests changes after 2 fix rounds",
    });
  });

  it("is paused with the handover's age and author before a running or red gate", () => {
    const base = fixture("paused");
    const handover = base.handovers[0];
    if (handover === undefined) throw new Error("paused fixture has no handover");
    const task: TaskDetail = {
      ...base,
      handovers: [
        {
          ...handover,
          by: "codex",
          createdAt: new Date(FIXTURE_NOW - 2 * HOUR - 5 * 60_000).toISOString(),
        },
      ],
      gate: runningGate(base),
    };
    expect(verdictOf(task, FIXTURE_NOW)).toMatchObject({
      rule: "paused",
      fill: "surface-2",
      text: "Paused 2 h ago by codex",
    });
  });

  it("names the running check while the gate runs, before the reviewing and stage rules", () => {
    const base = fixture("reviewing");
    const verdict = verdictOf({ ...base, gate: runningGate(base) }, FIXTURE_NOW);
    expect(verdict).toMatchObject({
      rule: "gate_running",
      fill: "neutral",
      text: "Gate running: ",
      code: "lint",
    });
  });

  it("shows the red gate line with the fix round in an agent stage", () => {
    const base = fixture("red-gate");
    const verdict = verdictOf({ ...base, gate: redGate(base), fix_rounds: 1 }, FIXTURE_NOW);
    expect(verdict).toMatchObject({
      rule: "gate_red",
      fill: "hold",
      text: "gate: RED (lint, proofs)",
      machine: true,
      aside: "fix round 1 of 2",
    });
  });

  it("does not call a red gate outside an agent stage: a terminal task stays merged", () => {
    const base = fixture("merged");
    expect(verdictOf({ ...base, gate: redGate(base) }, FIXTURE_NOW).rule).toBe("terminal");
  });

  it("shows the read model's current review round when the stage has a reviewer", () => {
    const base = fixture("reviewing");
    expect(verdictOf({ ...base, reviewRound: 2 }, FIXTURE_NOW)).toMatchObject({
      rule: "reviewing",
      fill: "neutral",
      text: "Review round 2 of 3",
    });
  });

  it("reports a merged task with its age in green", () => {
    const base = fixture("merged");
    expect(
      verdictOf(
        { ...base, finished_at: new Date(FIXTURE_NOW - 3 * HOUR).toISOString() },
        FIXTURE_NOW,
      ),
    ).toMatchObject({ rule: "terminal", fill: "go", text: "Merged 3 h ago" });
  });

  it("names any other terminal stage by its title", () => {
    const base = fixture("review-triage");
    expect(verdictOf({ ...base, stage: "posted", status: "done" }, FIXTURE_NOW)).toMatchObject({
      rule: "terminal",
      fill: "go",
      text: "Posted",
    });
  });

  it("otherwise shows the stage title and the human next sentence, never the agent's", () => {
    const base = fixture("refine-spec");
    expect(verdictOf(base, FIXTURE_NOW)).toMatchObject({
      rule: "stage",
      fill: "neutral",
      text: `Spec: ${base.humanNext}`,
    });
    expect(verdictOf(base, FIXTURE_NOW).text).not.toContain(base.next);
  });

  it("maps every fixture to the rule its state names", () => {
    expect(
      DETAIL_FIXTURES.map((entry) => [entry.id, verdictOf(entry.task, FIXTURE_NOW).rule]),
    ).toEqual([
      ["ready", "stage"],
      ["needs-human", "needs_human"],
      ["paused", "paused"],
      ["stale", "stage"],
      ["many-files", "stage"],
      ["gate-running", "gate_running"],
      ["red-gate", "gate_red"],
      ["reviewing", "reviewing"],
      ["merged", "terminal"],
      ["refine-spec", "stage"],
      ["review-triage", "stage"],
      ["review-posted", "terminal"],
      ["maintain-ready", "stage"],
    ]);
  });
});
