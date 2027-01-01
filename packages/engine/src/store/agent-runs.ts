import { agentLogSchema, agentRunSchema } from "@fctry/core";
import type { AgentRunRepo } from "../types.ts";
import { Table, type Statements } from "./table.ts";

/** Retain a tail per run, not a second unbounded copy of the harness transcript. */
const LOG_LINES = 200;

export function createAgentRunRepo(sql: Statements): AgentRunRepo {
  const table = new Table(
    sql,
    "agent_runs",
    "Agent run",
    {
      id: "text",
      taskId: "text",
      projectId: "text",
      title: "text",
      role: "text",
      runtime: "text",
      harness: "text",
      launch: ["launch_json", "json"],
      model: "text",
      effort: "text",
      cwd: "text",
      identity: "text",
      factorySessionId: "text",
      externalSessionId: "text",
      t3: ["t3_json", "json"],
      state: "text",
      startedAt: "text",
      attachedAt: "text",
      lastSeenAt: "text",
      endedAt: "text",
      error: "text",
      permissions: ["permissions_json", "json"],
      capabilities: ["capabilities_json", "json"],
    },
    // The fingerprint used to verify a reconnect is private to the engine.
    agentRunSchema.strip(),
  );
  return {
    get: (id) => table.get(id),
    latest: (taskId, role) =>
      table.one(
        `SELECT * FROM agent_runs WHERE task_id = :taskId AND (:role IS NULL OR role = :role)
       ORDER BY rowid DESC LIMIT 1`,
        { taskId, role: role ?? null },
      ),
    list: ({ id, project } = {}) =>
      table.all(
        `SELECT * FROM agent_runs WHERE rowid IN (
        SELECT rowid FROM agent_runs WHERE ended_at IS NULL
          AND (:id IS NULL OR task_id = :id) AND (:project IS NULL OR project_id = :project)
        UNION ALL
        SELECT * FROM (SELECT rowid FROM agent_runs WHERE ended_at IS NOT NULL
          AND (:id IS NULL OR task_id = :id) AND (:project IS NULL OR project_id = :project)
          ORDER BY rowid DESC LIMIT 100)
       ) ORDER BY rowid DESC`,
        { id: id ?? null, project: project ?? null },
      ),
    open: () => table.all("SELECT * FROM agent_runs WHERE ended_at IS NULL"),
    conversation: (taskId, role) =>
      table.one(
        `SELECT * FROM agent_runs WHERE task_id = :taskId AND role = :role AND attached_at IS NOT NULL
       ORDER BY rowid DESC LIMIT 1`,
        { taskId, role },
      ),
    current: (id, taskId, role) =>
      sql
        .get(
          `SELECT 1 FROM agent_runs c WHERE c.id = ? AND c.task_id = ? AND c.role = ?
         AND NOT EXISTS (SELECT 1 FROM agent_runs r WHERE r.task_id = c.task_id
           AND r.role = c.role AND r.rowid > c.rowid AND r.attached_at IS NOT NULL)`,
        )
        .get(id, taskId, role) !== undefined,
    insert: (run, identity) => table.insert({ ...run, identity }),
    matches: (id, identity) =>
      sql.get("SELECT 1 FROM agent_runs WHERE id = ? AND identity = ?").get(id, identity) !==
      undefined,
    endedSession: (id) =>
      sql
        .get("SELECT 1 FROM agent_runs WHERE factory_session_id = ? AND ended_at IS NOT NULL")
        .get(id) !== undefined,
    update: (id, patch) => table.update(id, patch),
    log(id, { at, kind, text }) {
      sql
        .get("INSERT INTO agent_logs (run_id, at, kind, text) VALUES (?, ?, ?, ?)")
        .run(id, at, kind, text.slice(0, 4096));
      sql
        .get(
          `DELETE FROM agent_logs WHERE run_id = ? AND rowid <=
        (SELECT rowid FROM agent_logs WHERE run_id = ? ORDER BY rowid DESC LIMIT 1 OFFSET ?)`,
        )
        .run(id, id, LOG_LINES);
    },
    logs: (id) =>
      sql
        .get("SELECT at, kind, text FROM agent_logs WHERE run_id = ? ORDER BY rowid")
        .all(id)
        .map((row) => agentLogSchema.parse(row)),
  };
}
