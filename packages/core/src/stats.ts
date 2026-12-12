import { z } from "zod";
import type { FactoryEvent } from "./events.ts";
import type { GateRun } from "./schemas/gate.ts";
import type { Proof } from "./schemas/proof.ts";
import type { Review } from "./schemas/review.ts";
import type { Task } from "./schemas/task.ts";
import type { Stats } from "./schemas/views.ts";
import { parseSpec } from "./spec.ts";

/** A figure whose denominator is below this is not measured (null). */
export const MIN_DENOMINATOR = 5;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** `stats.get` days: at most a leap year, today included, so reads and buckets stay bounded. */
export const statsDaysSchema = z.int().positive().max(366);

/** UTC midnight of the earliest day, shared by the read window and daily buckets. */
export function statsPeriodStart(nowMs: number, days: number): number {
  return (Math.floor(nowMs / DAY_MS) - days + 1) * DAY_MS;
}

/** The nearest-rank `p`-th percentile of `values`; null when fewer than `MIN_DENOMINATOR`. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length < MIN_DENOMINATOR) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1] ?? null;
}

/** `numerator / denominator`; null when the denominator is below `MIN_DENOMINATOR`. */
export function ratio(numerator: number, denominator: number): number | null {
  return denominator < MIN_DENOMINATOR ? null : numerator / denominator;
}

function hoursBetween(from: string, to: string): number {
  return Math.max(0, Date.parse(to) - Date.parse(from)) / HOUR_MS;
}

export interface StatsInput {
  projectId: string | null;
  days: number;
  /** The end of the period. */
  now: string;
  tasks: readonly Task[];
  /** Any order. Include the opening transition of each interval ending in the period. */
  events: readonly FactoryEvent[];
  gateRuns: readonly GateRun[];
  reviews: readonly Review[];
  proofs: readonly Proof[];
}

function groupBy<T>(items: readonly T[], key: (item: T) => string | null): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    if (k === null) continue;
    const group = groups.get(k);
    if (group === undefined) groups.set(k, [item]);
    else group.push(item);
  }
  return groups;
}

/**
 * The share of a finished task's frozen criteria with a passing proof at the change it finished
 * with: the change key of its last gate run that finished by then.
 */
function coverage(
  task: Task,
  runs: readonly GateRun[],
  proofs: readonly Proof[],
): { covered: number; total: number } {
  if (task.spec_frozen_hash === null || task.spec_md === null) return { covered: 0, total: 0 };
  const parsed = parseSpec(task.spec_md);
  if (!parsed.ok) return { covered: 0, total: 0 };
  const finished = Date.parse(task.finished_at ?? "");
  let latestStart = -Infinity;
  let changeKey: string | null = null;
  for (const run of runs) {
    if (run.finishedAt === null || Date.parse(run.finishedAt) > finished) continue;
    const started = Date.parse(run.startedAt);
    if (started >= latestStart) {
      latestStart = started;
      changeKey = run.changeKey;
    }
  }
  const total = parsed.spec.criteria.length;
  if (changeKey === null) return { covered: 0, total };
  const passed = new Set<string>();
  for (const proof of proofs) {
    if (proof.passed && proof.changeKey === changeKey && proof.criterionId !== null) {
      passed.add(proof.criterionId);
    }
  }
  let covered = 0;
  for (const criterion of parsed.spec.criteria) {
    if (passed.has(criterion.id)) covered += 1;
  }
  return { covered, total };
}

/**
 * `stats.get` over plain rows. The period is `days` whole UTC days ending with the day of `now`.
 * Finished means status `done` with `finished_at` in the period; a fix round is a
 * `changes-requested` review (`fix_rounds` itself restarts on PR feedback). Every figure whose
 * denominator is under 5 is null.
 */
export function computeStats(input: StatsInput): Stats {
  const nowMs = Date.parse(input.now);
  const start = statsPeriodStart(nowMs, input.days);
  const inPeriod = (ts: string | null) => {
    if (ts === null) return false;
    const at = Date.parse(ts);
    return at >= start && at <= nowMs;
  };

  const tasks = input.tasks.filter(
    (task) => input.projectId === null || task.project_id === input.projectId,
  );
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const ofTasks = <T>(rows: readonly T[], taskId: (row: T) => string | null) =>
    rows.filter((row) => {
      const id = taskId(row);
      return id !== null && byId.has(id);
    });
  const events = ofTasks(input.events, (event) => event.taskId).sort((a, b) => a.id - b.id);
  const eventsByTask = groupBy(events, (event) => event.taskId);
  const runs = ofTasks(input.gateRuns, (run) => run.taskId);
  const runsByTask = groupBy(runs, (run) => run.taskId);
  const reviewsByTask = groupBy(
    ofTasks(input.reviews, (r) => r.taskId),
    (r) => r.taskId,
  );
  const proofsByTask = groupBy(
    ofTasks(input.proofs, (p) => p.taskId),
    (p) => p.taskId,
  );

  const finishedPerDay = Array.from({ length: input.days }, (_, index) => ({
    date: new Date(start + index * DAY_MS).toISOString().slice(0, 10),
    count: 0,
  }));
  const finished: Task[] = [];
  for (const task of tasks) {
    if (task.status !== "done" || task.finished_at === null) continue;
    const at = Date.parse(task.finished_at);
    if (at < start || at > nowMs) continue;
    const day = finishedPerDay[Math.floor((at - start) / DAY_MS)];
    if (day !== undefined) day.count += 1;
    finished.push(task);
  }

  const leadTime = [...groupBy(finished, (task) => task.process_id)].map(([process, group]) => {
    const hours = group.flatMap((task) =>
      task.started_at === null || task.finished_at === null
        ? []
        : [hoursBetween(task.started_at, task.finished_at)],
    );
    return {
      process,
      n: hours.length,
      p50Hours: percentile(hours, 50),
      p90Hours: percentile(hours, 90),
    };
  });

  const stageDurations = new Map<string, { process: string; stage: string; hours: number[] }>();
  for (const [taskId, taskEvents] of eventsByTask) {
    const task = byId.get(taskId);
    if (task === undefined) continue;
    let enteredAt: string | null = null;
    for (const event of taskEvents) {
      if (event.type === "task.created") enteredAt = event.ts;
      if (event.type !== "task.stage_changed") continue;
      if (enteredAt !== null && inPeriod(event.ts)) {
        const key = `${task.process_id}\n${event.data.from}`;
        const entry = stageDurations.get(key) ?? {
          process: task.process_id,
          stage: event.data.from,
          hours: [],
        };
        entry.hours.push(hoursBetween(enteredAt, event.ts));
        stageDurations.set(key, entry);
      }
      enteredAt = event.ts;
    }
  }
  const stageTime = [...stageDurations.values()].map(({ process, stage, hours }) => ({
    process,
    stage,
    n: hours.length,
    medianHours: percentile(hours, 50),
  }));

  const firstReviews = tasks.flatMap((task) => {
    if (task.kind !== "build") return [];
    const first = (reviewsByTask.get(task.id) ?? []).reduce<Review | null>(
      (earliest, review) =>
        earliest === null || review.round < earliest.round ? review : earliest,
      null,
    );
    return first !== null && inPeriod(first.createdAt) ? [first] : [];
  });
  const firstPassReviewRate = ratio(
    firstReviews.filter((review) => review.verdict === "approve").length,
    firstReviews.length,
  );

  const finishedBuilds = finished.filter((task) => task.kind === "build");
  const fixRounds = finishedBuilds.map(
    (task) =>
      (reviewsByTask.get(task.id) ?? []).filter((review) => review.verdict === "changes-requested")
        .length,
  );
  const meanFixRounds =
    fixRounds.length < MIN_DENOMINATOR
      ? null
      : fixRounds.reduce((sum, rounds) => sum + rounds, 0) / fixRounds.length;

  const started = tasks.filter((task) => inPeriod(task.started_at));
  const escalationRate = ratio(
    started.filter((task) =>
      (eventsByTask.get(task.id) ?? []).some((event) => event.type === "task.needs_human"),
    ).length,
    started.length,
  );

  const checkRuns = new Map<string, { runs: number; failed: number }>();
  for (const run of runs) {
    if (!inPeriod(run.finishedAt)) continue;
    for (const check of run.checks) {
      const entry = checkRuns.get(check.id) ?? { runs: 0, failed: 0 };
      entry.runs += 1;
      if (check.status === "fail") entry.failed += 1;
      checkRuns.set(check.id, entry);
    }
  }
  const redRate = [...checkRuns]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([check, { runs: count, failed }]) => ({
      check,
      runs: count,
      rate: ratio(failed, count),
    }));

  const pauses = finished.map(
    (task) =>
      (eventsByTask.get(task.id) ?? []).filter((event) => event.type === "task.paused").length,
  );
  const pausesPerFinishedTask =
    pauses.length < MIN_DENOMINATOR
      ? null
      : pauses.reduce((sum, count) => sum + count, 0) / pauses.length;

  const pausedHours: number[] = [];
  for (const taskEvents of eventsByTask.values()) {
    let pausedAt: string | null = null;
    for (const event of taskEvents) {
      if (event.type === "task.paused") pausedAt = event.ts;
      else if (
        pausedAt !== null &&
        (event.type === "task.continued" || event.type === "task.cancelled")
      ) {
        if (inPeriod(event.ts)) pausedHours.push(hoursBetween(pausedAt, event.ts));
        pausedAt = null;
      }
    }
  }

  let covered = 0;
  let total = 0;
  for (const task of finished) {
    const result = coverage(task, runsByTask.get(task.id) ?? [], proofsByTask.get(task.id) ?? []);
    covered += result.covered;
    total += result.total;
  }

  return {
    projectId: input.projectId,
    days: input.days,
    finishedPerDay,
    leadTime,
    stageTime,
    firstPassReviewRate,
    meanFixRounds,
    escalationRate,
    redRate,
    pausesPerFinishedTask,
    medianPausedHours: percentile(pausedHours, 50),
    proofCoverage: ratio(covered, total),
  };
}
