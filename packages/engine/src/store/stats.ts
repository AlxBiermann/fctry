import { statsPeriodStart } from "@fctry/core";
import type { Store } from "../types.ts";
import { eventTable, taskTable } from "./core-repos.ts";
import { gateRunTable, proofTable, reviewTable } from "./record-repos.ts";
import type { Statements } from "./table.ts";

const scope = "(:projectId IS NULL OR t.project_id = :projectId)";
const finished = `SELECT t.id, t.kind, t.finished_at, t.spec_frozen_hash FROM tasks t
  WHERE t.status = 'done' AND t.finished_at BETWEEN :start AND :now AND ${scope}`;
const endpoints = `SELECT e.id, e.task_id, e.type FROM events e JOIN tasks t ON t.id = e.task_id
  WHERE e.type IN ('task.stage_changed', 'task.continued', 'task.cancelled')
    AND e.ts BETWEEN :start AND :now AND ${scope}`;
const firstReviews = `SELECT r.rowid AS position, r.task_id FROM reviews r JOIN tasks t ON t.id = r.task_id
  WHERE r.created_at BETWEEN :start AND :now AND t.kind = 'build' AND ${scope}
    AND r.rowid = (SELECT earliest.rowid FROM reviews earliest WHERE earliest.task_id = r.task_id
                   ORDER BY earliest.round, earliest.created_at, earliest.rowid LIMIT 1)`;
const runs = `SELECT g.rowid AS position, g.task_id FROM gate_runs g JOIN tasks t ON t.id = g.task_id
  WHERE g.finished_at BETWEEN :start AND :now AND ${scope}`;

/** Only tasks contributing to a metric, including work begun before the window. */
const taskRows = `WITH finished AS (${finished}), endpoints AS (${endpoints}),
                      first_reviews AS (${firstReviews}), runs AS (${runs})
  SELECT * FROM tasks t WHERE t.id IN (
    SELECT id FROM finished
    UNION ALL SELECT t.id FROM tasks t WHERE t.started_at BETWEEN :start AND :now AND ${scope}
    UNION ALL SELECT task_id FROM endpoints
    UNION ALL SELECT task_id FROM first_reviews
    UNION ALL SELECT task_id FROM runs
  ) ORDER BY t.created_at, t.rowid`;

// A duration belongs to the window of its end. Fetch the preceding transition by event id,
// even across midnight. A previous continue/cancel closes a pause and must not be skipped.
// Pause counts and escalations instead describe the lifetime of a finished or started task.
const eventRows = `WITH endpoints AS (${endpoints}), finished AS (${finished})
  SELECT * FROM events WHERE id IN (
    SELECT id FROM endpoints
    UNION ALL SELECT (SELECT max(p.id) FROM events p WHERE p.task_id = e.task_id AND p.id < e.id
                      AND p.type IN ('task.created', 'task.stage_changed'))
      FROM endpoints e WHERE e.type = 'task.stage_changed'
    UNION ALL SELECT (SELECT max(p.id) FROM events p WHERE p.task_id = e.task_id AND p.id < e.id
                      AND p.type IN ('task.paused', 'task.continued', 'task.cancelled'))
      FROM endpoints e WHERE e.type IN ('task.continued', 'task.cancelled')
    UNION ALL SELECT e.id FROM finished f JOIN events e ON e.task_id = f.id WHERE e.type = 'task.paused'
    UNION ALL SELECT (SELECT min(e.id) FROM events e WHERE e.task_id = t.id AND e.type = 'task.needs_human')
      FROM tasks t WHERE t.started_at BETWEEN :start AND :now AND ${scope}
  ) ORDER BY id`;

// Red rates use completion time. Coverage also needs the last run as of task completion,
// which may have finished before the window or been superseded since.
const gateRows = `WITH runs AS (${runs}), finished AS (${finished})
  SELECT * FROM gate_runs WHERE rowid IN (
    SELECT position FROM runs
    UNION ALL SELECT (SELECT g.rowid FROM gate_runs g WHERE g.task_id = f.id
                      AND g.finished_at <= f.finished_at ORDER BY g.started_at DESC, g.rowid DESC LIMIT 1)
      FROM finished f WHERE f.spec_frozen_hash IS NOT NULL
  ) ORDER BY started_at, rowid`;

// A build finished in the window contributes all its fix rounds. For other builds only the
// first review counts, and only when that first review itself falls in the window.
const reviewRows = `WITH first_reviews AS (${firstReviews}), finished AS (${finished})
  SELECT * FROM reviews WHERE rowid IN (
    SELECT position FROM first_reviews
    UNION ALL SELECT r.rowid FROM finished f JOIN reviews r ON r.task_id = f.id WHERE f.kind = 'build'
  ) ORDER BY round, created_at, rowid`;

const proofRows = `WITH finished AS (${finished})
  SELECT p.* FROM finished f JOIN proofs p ON p.task_id = f.id
  WHERE f.spec_frozen_hash IS NOT NULL AND p.passed = 1 AND p.criterion_id IS NOT NULL`;

export function createStatsReader(sql: Statements): Store["stats"] {
  const tasks = taskTable(sql);
  const events = eventTable(sql);
  const gateRuns = gateRunTable(sql);
  const reviews = reviewTable(sql);
  const proofs = proofTable(sql);
  return ({ projectId, days, now }) => {
    const start = new Date(statsPeriodStart(Date.parse(now), days)).toISOString();
    const params = { projectId, start, now };
    return {
      projectId,
      days,
      now,
      tasks: tasks.all(taskRows, params),
      events: events.all(eventRows, params),
      gateRuns: gateRuns.all(gateRows, params),
      reviews: reviews.all(reviewRows, params),
      proofs: proofs.all(proofRows, params),
    };
  };
}
