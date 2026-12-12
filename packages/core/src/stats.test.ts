import { describe, expect, it } from "vitest";
import type { EventDataMap, EventType, FactoryEvent } from "./events.ts";
import type { GateRun } from "./schemas/gate.ts";
import type { Proof } from "./schemas/proof.ts";
import type { Review } from "./schemas/review.ts";
import type { Task } from "./schemas/task.ts";
import { computeStats, percentile, ratio } from "./stats.ts";

const SPEC =
  "## Goal\n\ng\n\n## Scope\n\ns\n\n## Proof criteria\n\n- **P1** a: `true` exits 0\n- **P2** (screenshot) b";
const DAY = "2026-03-09T";
const at = (hours: number) =>
  new Date(Date.parse(`${DAY}00:00:00.000Z`) + hours * 3_600_000).toISOString();

function task(id: string, overrides: Partial<Task>): Task {
  return {
    id,
    project_id: "demo",
    kind: "build",
    process_id: "core/build",
    stage: "merged",
    status: "done",
    title: id,
    priority: 2,
    ticket: null,
    input: null,
    spec_md: SPEC,
    spec_frozen_hash: "frozen",
    spec_frozen_at: at(0),
    worktree_path: null,
    branch: null,
    base_ref: null,
    pr: null,
    agent: null,
    fix_rounds: 0,
    red_rounds: 0,
    last_red_hash: null,
    needs_human_reason: null,
    parent_task_id: null,
    created_at: at(0),
    updated_at: at(0),
    started_at: at(0),
    finished_at: null,
    ...overrides,
  };
}

let nextId = 1;
function event<T extends EventType>(taskId: string, type: T, ts: string, data: EventDataMap[T]) {
  return {
    id: nextId++,
    ts,
    projectId: "demo",
    taskId,
    type,
    actor: "system",
    data,
  } as FactoryEvent;
}

function run(taskId: string, changeKey: string, checks: [string, "pass" | "fail"][]): GateRun {
  return {
    id: `run-${taskId}`,
    taskId,
    trigger: "stage",
    startedAt: at(0.25),
    finishedAt: at(0.5),
    changeKey,
    head: null,
    configSha: null,
    green: checks.every(([, status]) => status === "pass"),
    checks: checks.map(([id, status]) => ({
      id,
      status,
      lines: [],
      fix: null,
      reason: null,
      durationMs: 1,
    })),
    report: null,
  };
}

function review(taskId: string, round: number, verdict: Review["verdict"]): Review {
  return {
    id: `${taskId}-r${String(round)}`,
    taskId,
    round,
    sessionId: "s",
    reviewer: "claude",
    verdict,
    changeKey: null,
    findings: [],
    createdAt: at(round),
  };
}

function proof(taskId: string, criterionId: string, changeKey: string): Proof {
  return {
    id: `${taskId}-${criterionId}`,
    taskId,
    criterionId,
    kind: criterionId === "P1" ? "command" : "screenshot",
    claim: null,
    command: null,
    expectExit: null,
    expectOutput: null,
    exitCode: null,
    passed: true,
    transcriptPath: null,
    artifactPath: null,
    mime: null,
    caption: null,
    changeKey,
    createdAt: at(0.4),
  };
}

const LEAD_HOURS = [1, 2, 3, 4, 10];
const BUILDS = ["B-1", "B-2", "B-3", "B-4", "B-5"];

const TASKS: Task[] = [
  ...BUILDS.map((id, index) => task(id, { finished_at: at(LEAD_HOURS[index] ?? 0) })),
  task("F-1", {
    kind: "refine",
    process_id: "core/refine",
    spec_frozen_hash: null,
    started_at: "2026-03-08T00:00:00.000Z",
    finished_at: "2026-03-08T06:00:00.000Z",
  }),
  task("B-6", { started_at: "2026-03-01T00:00:00.000Z", finished_at: "2026-03-01T05:00:00.000Z" }),
  task("X-1", { project_id: "other", finished_at: at(5) }),
];

const EVENTS: FactoryEvent[] = [
  ...BUILDS.flatMap((id, index) => [
    event(id, "task.created", at(0), {
      kind: "build",
      process: "core/build",
      stage: "ready",
      title: id,
      parentTaskId: null,
    }),
    event(id, "task.stage_changed", at(index + 1), {
      from: "ready",
      to: "building",
      forced: false,
    }),
    event(id, "task.stage_changed", at(index + 3), {
      from: "building",
      to: "merged",
      forced: false,
    }),
  ]),
  ...[
    ["B-1", 0, 1],
    ["B-1", 2, 4],
    ["B-2", 0, 3],
    ["B-2", 4, 8],
    ["B-3", 0, 5],
  ].flatMap(([id, from, hours]) => [
    event(String(id), "task.paused", at(Number(from)), { handoverId: "h", summary: "s" }),
    event(String(id), "task.continued", at(Number(from) + Number(hours)), {
      sessionId: "s",
      handoverId: "h",
    }),
  ]),
  event("B-5", "task.needs_human", at(3), {
    reason: "Review still requests changes after 2 fix rounds",
  }),
];

const RUNS: GateRun[] = BUILDS.map((id, index) =>
  run(id, `k${id}`, [
    ["lint", index === 4 ? "fail" : "pass"],
    ["proofs", "pass"],
    ...(index < 4 ? [["audit", "pass"] as [string, "pass"]] : []),
  ]),
);

const REVIEWS: Review[] = [
  review("B-1", 1, "approve"),
  review("B-2", 1, "approve"),
  review("B-3", 1, "approve"),
  review("B-4", 1, "changes-requested"),
  review("B-4", 2, "approve"),
  review("B-5", 2, "changes-requested"),
  review("B-5", 1, "changes-requested"),
  review("B-5", 3, "approve"),
];

const PROOFS: Proof[] = [
  ...BUILDS.map((id) => proof(id, "P1", `k${id}`)),
  ...BUILDS.slice(0, 4).map((id) => proof(id, "P2", `k${id}`)),
  proof("B-5", "P2", "stale"),
];

const INPUT = {
  projectId: "demo",
  days: 7,
  now: "2026-03-10T12:00:00.000Z",
  tasks: TASKS,
  events: EVENTS,
  gateRuns: RUNS,
  reviews: REVIEWS,
  proofs: PROOFS,
};

describe("percentile and ratio", () => {
  it("use the nearest rank", () => {
    expect(percentile([10, 1, 4, 3, 2], 50)).toBe(3);
    expect(percentile([10, 1, 4, 3, 2], 90)).toBe(10);
    expect(percentile([1, 2, 3, 4, 5, 6], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90)).toBe(9);
  });

  it("are null below a denominator of 5", () => {
    expect(ratio(3, 4)).toBeNull();
    expect(ratio(0, 0)).toBeNull();
    expect(ratio(1, 5)).toBe(0.2);
    expect(percentile([1, 2, 3, 4], 50)).toBeNull();
  });
});

describe("computeStats", () => {
  const stats = computeStats(INPUT);

  it("counts finished tasks per UTC day of the period", () => {
    expect(stats.finishedPerDay).toEqual([
      { date: "2026-03-04", count: 0 },
      { date: "2026-03-05", count: 0 },
      { date: "2026-03-06", count: 0 },
      { date: "2026-03-07", count: 0 },
      { date: "2026-03-08", count: 1 },
      { date: "2026-03-09", count: 5 },
      { date: "2026-03-10", count: 0 },
    ]);
    const all = computeStats({ ...INPUT, projectId: null });
    expect(all.finishedPerDay.find((day) => day.date === "2026-03-09")?.count).toBe(6);
  });

  it("computes lead time percentiles per process, null under 5 tasks", () => {
    expect(stats.leadTime).toEqual([
      { process: "core/build", n: 5, p50Hours: 3, p90Hours: 10 },
      { process: "core/refine", n: 1, p50Hours: null, p90Hours: null },
    ]);
  });

  it("computes the median time per stage from stage changes", () => {
    expect(stats.stageTime).toEqual([
      { process: "core/build", stage: "ready", n: 5, medianHours: 3 },
      { process: "core/build", stage: "building", n: 5, medianHours: 2 },
    ]);
  });

  it("computes review, fix-round, escalation, pause and coverage figures", () => {
    expect(stats.firstPassReviewRate).toBe(3 / 5);
    expect(stats.meanFixRounds).toBe(3 / 5);
    expect(stats.escalationRate).toBe(1 / 6);
    expect(stats.pausesPerFinishedTask).toBe(5 / 6);
    expect(stats.medianPausedHours).toBe(4);
    expect(stats.proofCoverage).toBe(9 / 10);
  });

  it("computes the red rate per check, null under 5 runs", () => {
    expect(stats.redRate).toEqual([
      { check: "audit", runs: 4, rate: null },
      { check: "lint", runs: 5, rate: 1 / 5 },
      { check: "proofs", runs: 5, rate: 0 },
    ]);
  });

  it("buckets the first instant of the period and now, not the instant before it", () => {
    const edges = computeStats({
      ...INPUT,
      tasks: [
        task("E-1", { finished_at: "2026-03-04T00:00:00.000Z" }),
        task("E-2", { finished_at: "2026-03-03T23:59:59.999Z" }),
        task("E-3", { finished_at: INPUT.now }),
        task("E-4", { finished_at: "2026-03-10T12:00:00.001Z" }),
      ],
      events: [],
    });
    expect(edges.finishedPerDay.map((day) => day.count)).toEqual([1, 0, 0, 0, 0, 0, 1]);
  });

  it("measures a stage and a pause that began before the period", () => {
    const crossing = computeStats({
      ...INPUT,
      days: 1,
      tasks: BUILDS.map((id) => task(id, {})),
      // Only the boundary events the store reads: each interval's opening and closing event.
      events: BUILDS.flatMap((id) => [
        event(id, "task.created", "2026-03-09T20:00:00.000Z", {
          kind: "build",
          process: "core/build",
          stage: "ready",
          title: id,
          parentTaskId: null,
        }),
        event(id, "task.paused", "2026-03-09T22:00:00.000Z", { handoverId: "h", summary: "s" }),
        event(id, "task.continued", "2026-03-10T01:00:00.000Z", {
          sessionId: "s",
          handoverId: "h",
        }),
        event(id, "task.stage_changed", "2026-03-10T02:00:00.000Z", {
          from: "ready",
          to: "building",
          forced: false,
        }),
      ]),
    });
    expect(crossing.stageTime).toEqual([
      { process: "core/build", stage: "ready", n: 5, medianHours: 6 },
    ]);
    expect(crossing.medianPausedHours).toBe(3);
  });

  it("returns null for a figure whose denominator is 4", () => {
    const four = computeStats({
      ...INPUT,
      tasks: TASKS.filter((t) => t.id !== "B-5" && t.id !== "F-1"),
    });
    expect(four.firstPassReviewRate).toBeNull();
    expect(four.meanFixRounds).toBeNull();
    expect(four.escalationRate).toBeNull();
    expect(four.pausesPerFinishedTask).toBeNull();
    expect(four.leadTime).toEqual([
      { process: "core/build", n: 4, p50Hours: null, p90Hours: null },
    ]);
    expect(four.medianPausedHours).toBe(4);
  });
});
