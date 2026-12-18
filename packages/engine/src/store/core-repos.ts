import { resolve } from "node:path";
import {
  counterKey,
  factoryEventSchema,
  pluginApprovedShaKey,
  pluginApprovedVersionKey,
  pluginEnabledSeqKey,
  projectSchema,
  taskSchema,
} from "@fctry/core";
import type { FactoryEvent, Project, Task } from "@fctry/core";
import type {
  EventFilter,
  EventRepo,
  MetaRepo,
  NewTask,
  ProjectRepo,
  TaskEventFacts,
  TaskFilter,
  TaskPatch,
  TaskRepo,
} from "../types.ts";
import { Table, now } from "./table.ts";
import type { Statements } from "./table.ts";

function asList(value: string | readonly string[] | undefined): string | null {
  if (value === undefined) return null;
  return JSON.stringify(typeof value === "string" ? [value] : value);
}

export function createMetaRepo(sql: Statements): MetaRepo {
  return {
    get(key) {
      const row = sql.get("SELECT value FROM meta WHERE key = ?").get(key);
      return row === undefined ? null : String(row.value);
    },
    set(key, value) {
      sql
        .get(
          "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        )
        .run(key, value);
    },
    delete(key) {
      sql.get("DELETE FROM meta WHERE key = ?").run(key);
    },
    nextCounter(name) {
      const row = sql
        .get(
          "INSERT INTO meta (key, value) VALUES (?, '1') ON CONFLICT (key) DO UPDATE SET value = CAST(value AS INTEGER) + 1 RETURNING value",
        )
        .get(counterKey(name));
      return Number(row?.value);
    },
  };
}

export function projectTable(sql: Statements): Table<Project> {
  return new Table(
    sql,
    "projects",
    "Project",
    {
      id: "text",
      name: "text",
      repoPath: "text",
      defaultBranch: "text",
      harness: "text",
      settings: ["settings_json", "json"],
      createdAt: "text",
    },
    projectSchema,
  );
}

/** Tables whose rows belong to a task, deleted with their project. */
const TASK_CHILD_TABLES = [
  "sessions",
  "handovers",
  "gate_runs",
  "proofs",
  "reviews",
  "feedback",
  "decisions",
] as const;

export function createProjectRepo(
  sql: Statements,
  transaction: <T>(fn: () => T) => T,
): ProjectRepo {
  const table = projectTable(sql);
  return {
    get: (id) => table.get(id),
    getByPath: (repoPath) =>
      table.one("SELECT * FROM projects WHERE repo_path = :repoPath", { repoPath }),
    list: () => table.all("SELECT * FROM projects ORDER BY name, id"),
    insert: (project) => table.insert({ ...project, createdAt: now() }),
    update: (id, patch) => table.update(id, patch),
    delete(id) {
      transaction(() => {
        const params = { id };
        const ofProjectTasks = "task_id IN (SELECT id FROM tasks WHERE project_id = :id)";
        for (const name of TASK_CHILD_TABLES) {
          sql.get(`DELETE FROM ${name} WHERE ${ofProjectTasks}`).run(params);
        }
        sql.get(`DELETE FROM events WHERE project_id = :id OR ${ofProjectTasks}`).run(params);
        sql.get(`DELETE FROM corrections WHERE project_id = :id OR ${ofProjectTasks}`).run(params);
        sql.get(`DELETE FROM errors WHERE project_id = :id OR ${ofProjectTasks}`).run(params);
        const plugins = sql
          .get("SELECT id FROM plugins WHERE project_id = :id")
          .all(params)
          .map((row) => String(row.id));
        for (const pluginId of plugins) {
          sql.get("DELETE FROM plugin_kv WHERE plugin_id = ?").run(pluginId);
          sql
            .get("DELETE FROM meta WHERE key IN (?, ?, ?)")
            .run(
              pluginApprovedShaKey(pluginId),
              pluginApprovedVersionKey(pluginId),
              pluginEnabledSeqKey(pluginId),
            );
        }
        sql.get("DELETE FROM plugins WHERE project_id = :id").run(params);
        sql.get("DELETE FROM tasks WHERE project_id = :id").run(params);
        sql.get("DELETE FROM projects WHERE id = :id").run(params);
      });
    },
  };
}

export function taskTable(sql: Statements): Table<Task> {
  return new Table(
    sql,
    "tasks",
    "Task",
    {
      id: "text",
      project_id: "text",
      kind: "text",
      process_id: "text",
      stage: "text",
      status: "text",
      automation_held: "bool",
      title: "text",
      priority: "int",
      ticket: ["ticket_json", "json"],
      input: ["input_json", "json"],
      spec_md: "text",
      spec_frozen_hash: "text",
      spec_frozen_at: "text",
      worktree_path: "text",
      branch: "text",
      base_ref: "text",
      pr: ["pr_json", "json"],
      agent: ["agent_json", "json"],
      fix_rounds: "int",
      red_rounds: "int",
      last_red_hash: "text",
      needs_human_reason: "text",
      parent_task_id: "text",
      created_at: "text",
      updated_at: "text",
      started_at: "text",
      finished_at: "text",
    },
    taskSchema,
  );
}

export function createTaskRepo(sql: Statements): TaskRepo {
  const table = taskTable(sql);
  return {
    get: (id) => table.get(id),
    list(filter: TaskFilter = {}) {
      const where = `WHERE (:projectId IS NULL OR project_id = :projectId)
           AND (:kind IS NULL OR kind = :kind)
           AND (:processId IS NULL OR process_id = :processId)
           AND (:stage IS NULL OR stage = :stage)
           AND (:statuses IS NULL OR status IN (SELECT value FROM json_each(:statuses)))
           AND (:parentTaskId IS NULL OR parent_task_id = :parentTaskId)`;
      return table.all(
        `SELECT * FROM (
           SELECT *, rowid AS position FROM tasks ${where}
           ORDER BY created_at DESC, rowid DESC LIMIT :limit
         ) ORDER BY created_at, position`,
        {
          projectId: filter.projectId ?? null,
          kind: filter.kind ?? null,
          processId: filter.processId ?? null,
          stage: filter.stage ?? null,
          statuses: asList(filter.status),
          parentTaskId: filter.parentTaskId ?? null,
          limit: filter.limit ?? -1,
        },
      );
    },
    insert(task: NewTask) {
      const ts = now();
      return table.insert({ automation_held: false, ...task, created_at: ts, updated_at: ts });
    },
    update: (id, patch: TaskPatch) => table.update(id, { ...patch, updated_at: now() }),
    findByTicket: (projectId, source, externalId) =>
      table.one(
        `SELECT * FROM tasks
         WHERE project_id = :projectId AND status != 'cancelled'
           AND json_extract(ticket_json, '$.source') = :source
           AND json_extract(ticket_json, '$.externalId') = :externalId
         ORDER BY created_at, rowid LIMIT 1`,
        { projectId, source, externalId },
      ),
    findByWorktree(cwd) {
      return table.one(
        `SELECT * FROM tasks
         WHERE worktree_path IS NOT NULL
           AND (worktree_path = :cwd OR substr(:cwd, 1, length(worktree_path) + 1) = worktree_path || '/')
         ORDER BY CASE WHEN status IN ('done', 'cancelled') THEN 1 ELSE 0 END,
                  length(worktree_path) DESC, updated_at DESC, rowid DESC
         LIMIT 1`,
        { cwd: resolve(cwd) },
      );
    },
  };
}

export function eventTable(sql: Statements): Table<FactoryEvent> {
  return new Table(
    sql,
    "events",
    "Event",
    {
      id: "int",
      ts: "text",
      projectId: "text",
      taskId: "text",
      type: "text",
      actor: "text",
      data: ["data_json", "json"],
    },
    factoryEventSchema,
  );
}

export function createEventRepo(sql: Statements): EventRepo {
  const table = eventTable(sql);
  return {
    append: (event) => table.insert({ ...event, ts: now() }),
    since: (id, limit) =>
      table.all("SELECT * FROM events WHERE id > :id ORDER BY id LIMIT :limit", {
        id,
        limit: limit ?? -1,
      }),
    listByTask: (taskId, sinceId = 0) =>
      table.all("SELECT * FROM events WHERE task_id = :taskId AND id > :sinceId ORDER BY id", {
        taskId,
        sinceId,
      }),
    stageEntryId(taskId) {
      const row = sql
        .get(
          `SELECT id FROM events WHERE task_id = ? AND type IN ('task.stage_changed', 'task.overridden')
         ORDER BY id DESC LIMIT 1`,
        )
        .get(taskId);
      return Number(row?.id ?? 0);
    },
    gateStartedHere(taskId, runId) {
      const row = sql
        .get(
          `SELECT json_extract(data_json, '$.runId') AS run FROM events
         WHERE task_id = ? AND type IN ('gate.started', 'task.stage_changed', 'task.overridden')
         ORDER BY id DESC LIMIT 1`,
        )
        .get(taskId);
      return row?.run === runId;
    },
    approvalIdHere(taskId) {
      const row = sql
        .get(
          `SELECT CASE WHEN type = 'review.submitted' AND json_extract(data_json, '$.verdict') = 'approve'
             THEN json_extract(data_json, '$.reviewId') END AS approval
           FROM events WHERE task_id = ? AND type IN ('review.submitted', 'task.stage_changed', 'task.overridden')
           ORDER BY id DESC LIMIT 1`,
        )
        .get(taskId);
      return typeof row?.approval === "string" ? row.approval : null;
    },
    changedSinceGate(taskId, runId) {
      const row = sql
        .get(
          `SELECT
             COALESCE(MAX(type = 'proof.removed' AND json_extract(data_json, '$.passed')
               AND json_extract(data_json, '$.criterionId') IS NOT NULL), 0)
               AS proofs,
             COALESCE(MAX(type = 'spec.criteria_changed'), 0) AS criteria
           FROM events
           WHERE task_id = :taskId AND type IN ('proof.removed', 'spec.criteria_changed')
             AND id > (SELECT id FROM events WHERE task_id = :taskId AND type = 'gate.started'
               AND json_extract(data_json, '$.runId') = :runId)`,
        )
        .get({ taskId, runId });
      return { proofs: Number(row?.proofs) === 1, criteria: Number(row?.criteria) === 1 };
    },
    taskFacts(ids) {
      const facts = new Map<string, TaskEventFacts>();
      if (ids.length === 0) return facts;
      // Indexed last-row lookups, not a scan of every event payload in the history.
      const rows = sql
        .get(
          `SELECT t.id,
             COALESCE((SELECT ts FROM events WHERE task_id = t.id
               ORDER BY id DESC LIMIT 1), t.updated_at) AS last_event,
             COALESCE((SELECT ts FROM events WHERE task_id = t.id AND type = 'task.stage_changed'
               AND json_extract(data_json, '$.to') = t.stage
               ORDER BY id DESC LIMIT 1), t.created_at) AS entered,
             (SELECT ts FROM events WHERE task_id = t.id AND type = 'task.needs_human'
               ORDER BY id DESC LIMIT 1) AS escalated
           FROM tasks t WHERE t.id IN (SELECT value FROM json_each(?))`,
        )
        .iterate(JSON.stringify(ids));
      for (const row of rows) {
        facts.set(String(row.id), {
          lastEventAt: String(row.last_event),
          enteredStageAt: String(row.entered),
          needsHumanAt: row.escalated === null ? null : String(row.escalated),
        });
      }
      return facts;
    },
    pageByTask: (taskId, limit, before) =>
      table.all(
        `SELECT * FROM events WHERE task_id = :taskId AND (:before IS NULL OR id < :before)
         ORDER BY id DESC LIMIT :limit`,
        { taskId, before: before ?? null, limit },
      ),
    countByTask(taskId) {
      const row = sql.get("SELECT count(*) AS n FROM events WHERE task_id = ?").get(taskId);
      return Number(row?.n ?? 0);
    },
    list(filter: EventFilter = {}) {
      return table.all(
        `SELECT * FROM events
         WHERE (:projectId IS NULL OR project_id = :projectId)
           AND (:taskId IS NULL OR task_id = :taskId)
           AND (:types IS NULL OR type IN (SELECT value FROM json_each(:types)))
           AND (:from IS NULL OR ts >= :from)
         ORDER BY id`,
        {
          projectId: filter.projectId ?? null,
          taskId: filter.taskId ?? null,
          types: asList(filter.types),
          from: filter.from ?? null,
        },
      );
    },
    latestId() {
      const row = sql.get("SELECT max(id) AS id FROM events").get();
      return Number(row?.id ?? 0);
    },
  };
}
