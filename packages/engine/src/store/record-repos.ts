import { randomUUID } from "node:crypto";
import {
  correctionSchema,
  decisionSchema,
  errorRecordSchema,
  feedbackSchema,
  gateRunSchema,
  handoverSchema,
  pluginApprovedShaKey,
  pluginApprovedVersionKey,
  pluginEnabledSeqKey,
  pluginRecordSchema,
  proofSchema,
  reviewSchema,
  sessionSchema,
} from "@fctry/core";
import type {
  CorrectionRepo,
  DecisionRepo,
  ErrorRepo,
  FeedbackRepo,
  GateRunRepo,
  HandoverRepo,
  PluginKvRepo,
  PluginRepo,
  ProofRepo,
  ReviewRepo,
  SessionRepo,
} from "../types.ts";
import { Table, now } from "./table.ts";
import type { Statements } from "./table.ts";

export function createSessionRepo(sql: Statements): SessionRepo {
  const table = new Table(
    sql,
    "sessions",
    "Session",
    {
      id: "text",
      taskId: "text",
      role: "text",
      agentLabel: "text",
      harness: "text",
      cwd: "text",
      startedAt: "text",
      endedAt: "text",
      endReason: "text",
    },
    sessionSchema,
  );
  return {
    get: (id) => table.get(id),
    insert: (session) =>
      table.insert({
        ...session,
        id: randomUUID(),
        startedAt: now(),
        endedAt: null,
        endReason: null,
      }),
    listByTask: (taskId) =>
      table.all("SELECT * FROM sessions WHERE task_id = :taskId ORDER BY started_at, rowid", {
        taskId,
      }),
    listOpen: (taskId, role) =>
      table.all(
        `SELECT * FROM sessions
         WHERE task_id = :taskId AND ended_at IS NULL AND (:role IS NULL OR role = :role)
         ORDER BY started_at, rowid`,
        { taskId, role: role ?? null },
      ),
    end: (id, reason) => table.update(id, { endedAt: now(), endReason: reason }),
  };
}

export function createHandoverRepo(sql: Statements): HandoverRepo {
  const table = new Table(
    sql,
    "handovers",
    "Handover",
    {
      id: "text",
      taskId: "text",
      sessionId: "text",
      by: "text",
      createdAt: "text",
      body: ["body_json", "json"],
      git: ["git_json", "json"],
      consumedAt: "text",
    },
    handoverSchema,
  );
  const newestFirst =
    "SELECT * FROM handovers WHERE task_id = :taskId ORDER BY created_at DESC, rowid DESC";
  return {
    insert: (handover) =>
      table.insert({ ...handover, id: randomUUID(), createdAt: now(), consumedAt: null }),
    latest: (taskId) => table.one(`${newestFirst} LIMIT 1`, { taskId }),
    listByTask: (taskId) => table.all(newestFirst, { taskId }),
    consume: (id) => table.update(id, { consumedAt: now() }),
    consumeDeferred: (taskId) =>
      // A new destination supersedes the deferred handover. Toggling automation in place does not.
      table.one(
        `UPDATE handovers SET consumed_at = :ts
         WHERE task_id = :taskId AND consumed_at IS NULL AND id = (
           SELECT json_extract(data_json, '$.handoverId') FROM events
           WHERE task_id = :taskId AND type IN ('task.continued', 'task.reopened', 'task.overridden')
             AND NOT (type = 'task.overridden'
               AND json_extract(data_json, '$.fromStatus') = 'active'
               AND json_extract(data_json, '$.status') = 'active'
               AND json_extract(data_json, '$.fromStage') = json_extract(data_json, '$.stage'))
           ORDER BY id DESC LIMIT 1
         ) RETURNING *`,
        { taskId, ts: now() },
      ),
  };
}

export function gateRunTable(sql: Statements) {
  return new Table(
    sql,
    "gate_runs",
    "Gate run",
    {
      id: "text",
      taskId: "text",
      trigger: "text",
      startedAt: "text",
      finishedAt: "text",
      changeKey: "text",
      head: "text",
      configSha: "text",
      green: "bool",
      checks: ["checks_json", "json"],
      report: "text",
    },
    gateRunSchema,
  );
}

export function createGateRunRepo(sql: Statements): GateRunRepo {
  const table = gateRunTable(sql);
  const newestFirst =
    "SELECT * FROM gate_runs WHERE task_id = :taskId ORDER BY started_at DESC, rowid DESC";
  return {
    get: (id) => table.get(id),
    insert: (run) => table.insert({ ...run, id: randomUUID(), startedAt: now() }),
    update: (id, patch) => table.update(id, patch),
    latest: (taskId) => table.one(`${newestFirst} LIMIT 1`, { taskId }),
    running: (taskId) =>
      table.one(
        `SELECT * FROM gate_runs WHERE task_id = :taskId AND finished_at IS NULL
         ORDER BY started_at DESC, rowid DESC LIMIT 1`,
        { taskId },
      ),
    listByTask: (taskId) => table.all(newestFirst, { taskId }),
  };
}

export function proofTable(sql: Statements) {
  return new Table(
    sql,
    "proofs",
    "Proof",
    {
      id: "text",
      taskId: "text",
      criterionId: "text",
      kind: "text",
      claim: "text",
      command: "text",
      expectExit: "int",
      expectOutput: "text",
      exitCode: "int",
      passed: "bool",
      transcriptPath: "text",
      artifactPath: "text",
      mime: "text",
      caption: "text",
      changeKey: "text",
      createdAt: "text",
    },
    proofSchema,
  );
}

export function createProofRepo(sql: Statements): ProofRepo {
  const table = proofTable(sql);
  return {
    get: (id) => table.get(id),
    insert: (proof) => table.insert({ ...proof, id: proof.id ?? randomUUID(), createdAt: now() }),
    delete(id) {
      sql.get("DELETE FROM proofs WHERE id = ?").run(id);
    },
    listByTask: (taskId) =>
      table.all(
        "SELECT * FROM proofs WHERE task_id = :taskId ORDER BY created_at DESC, rowid DESC",
        { taskId },
      ),
  };
}

export function reviewTable(sql: Statements) {
  return new Table(
    sql,
    "reviews",
    "Review",
    {
      id: "text",
      taskId: "text",
      round: "int",
      sessionId: "text",
      reviewer: "text",
      verdict: "text",
      changeKey: "text",
      findings: ["findings_json", "json"],
      createdAt: "text",
    },
    reviewSchema,
  );
}

export function createReviewRepo(sql: Statements): ReviewRepo {
  const table = reviewTable(sql);
  return {
    get: (id) => table.get(id),
    insert: (review) => table.insert({ ...review, id: randomUUID(), createdAt: now() }),
    listByTask: (taskId) =>
      table.all("SELECT * FROM reviews WHERE task_id = :taskId ORDER BY round, created_at, rowid", {
        taskId,
      }),
    latest: (taskId) =>
      table.one(
        `SELECT * FROM reviews WHERE task_id = :taskId
         ORDER BY round DESC, created_at DESC, rowid DESC LIMIT 1`,
        { taskId },
      ),
    updateFindings: (id, findings) => table.update(id, { findings }),
  };
}

export function createFeedbackRepo(sql: Statements): FeedbackRepo {
  const table = new Table(
    sql,
    "feedback",
    "Feedback",
    {
      id: "text",
      taskId: "text",
      source: "text",
      body: "text",
      file: "text",
      line: "int",
      createdAt: "text",
      resolvedAt: "text",
    },
    feedbackSchema,
  );
  return {
    get: (id) => table.get(id),
    insert: (feedback) =>
      table.insert({ ...feedback, id: randomUUID(), createdAt: now(), resolvedAt: null }),
    listByTask: (taskId, filter = {}) =>
      table.all(
        `SELECT * FROM feedback
         WHERE task_id = :taskId
           AND (:open IS NULL OR (resolved_at IS NULL) = :open)
         ORDER BY created_at, rowid`,
        { taskId, open: filter.open === undefined ? null : Number(filter.open) },
      ),
    resolve: (id) => table.update(id, { resolvedAt: now() }),
  };
}

export function createDecisionRepo(sql: Statements): DecisionRepo {
  const table = new Table(
    sql,
    "decisions",
    "Decision",
    {
      id: "text",
      taskId: "text",
      kind: "text",
      question: "text",
      answer: "text",
      recommended: "text",
      ref: "text",
      createdAt: "text",
      answeredAt: "text",
    },
    decisionSchema,
  );
  return {
    get: (id) => table.get(id),
    insert(decision) {
      const ts = now();
      return table.insert({
        ...decision,
        id: randomUUID(),
        createdAt: ts,
        answeredAt: decision.answer === null ? null : ts,
      });
    },
    listByTask: (taskId) =>
      table.all(
        "SELECT * FROM decisions WHERE task_id = :taskId ORDER BY created_at DESC, rowid DESC",
        { taskId },
      ),
    answer: (id, answer) => table.update(id, { answer, answeredAt: now() }),
  };
}

export function createCorrectionRepo(sql: Statements): CorrectionRepo {
  const table = new Table(
    sql,
    "corrections",
    "Correction",
    {
      id: "text",
      date: "text",
      projectId: "text",
      taskId: "text",
      class: "text",
      source: "text",
      note: "text",
      rule: "text",
    },
    correctionSchema,
  );
  return {
    get: (id) => table.get(id),
    insert: (correction) => table.insert({ ...correction, id: randomUUID(), date: now() }),
    list: (filter = {}) =>
      table.all(
        `SELECT * FROM corrections
         WHERE (:projectId IS NULL OR project_id = :projectId)
           AND (:taskId IS NULL OR task_id = :taskId)
           AND (:class IS NULL OR class = :class)
         ORDER BY date, rowid`,
        {
          projectId: filter.projectId ?? null,
          taskId: filter.taskId ?? null,
          class: filter.class ?? null,
        },
      ),
    update: (id, patch) => table.update(id, patch),
    setRule: (cls, rule) =>
      Number(
        sql.get("UPDATE corrections SET rule = :rule WHERE class = :cls").run({ cls, rule })
          .changes,
      ),
  };
}

export function createErrorRepo(sql: Statements): ErrorRepo {
  const table = new Table(
    sql,
    "errors",
    "Error",
    {
      id: "text",
      ts: "text",
      projectId: "text",
      taskId: "text",
      source: "text",
      message: "text",
      detail: "text",
      resolvedAt: "text",
    },
    errorRecordSchema,
  );
  return {
    get: (id) => table.get(id),
    insert: (error) => table.insert({ ...error, id: randomUUID(), ts: now(), resolvedAt: null }),
    list: (filter = {}) =>
      table.all(
        `SELECT * FROM errors
         WHERE (:projectId IS NULL OR project_id = :projectId)
           AND (:resolved IS NULL OR (resolved_at IS NOT NULL) = :resolved)
         ORDER BY ts DESC, rowid DESC`,
        {
          projectId: filter.projectId ?? null,
          resolved: filter.resolved === undefined ? null : Number(filter.resolved),
        },
      ),
    resolve: (id) => table.update(id, { resolvedAt: now() }),
  };
}

export function createPluginRepo(sql: Statements, transaction: <T>(fn: () => T) => T): PluginRepo {
  const table = new Table(
    sql,
    "plugins",
    "Plugin",
    {
      id: "text",
      scope: "text",
      projectId: "text",
      path: "text",
      version: "text",
      enabled: "bool",
      approved: "bool",
      state: "text",
      error: "text",
      loadedAt: "text",
    },
    pluginRecordSchema,
  );
  return {
    get: (id) => table.get(id),
    list: () => table.all("SELECT * FROM plugins ORDER BY id"),
    upsert(plugin) {
      const params = table.encode(plugin, true);
      const names = Object.keys(params);
      const row = sql
        .get(
          `INSERT INTO plugins (${names.join(", ")}) VALUES (${names.map((name) => `:${name}`).join(", ")})
           ON CONFLICT (id) DO UPDATE SET ${names
             .filter((name) => name !== "id")
             .map((name) => `${name} = excluded.${name}`)
             .join(", ")}
           RETURNING *`,
        )
        .get(params);
      if (row === undefined) throw new Error("upsert into plugins returned no row");
      return table.decode(row);
    },
    update: (id, patch) => table.update(id, patch),
    delete(id) {
      transaction(() => {
        sql.get("DELETE FROM plugin_kv WHERE plugin_id = ?").run(id);
        sql
          .get("DELETE FROM meta WHERE key IN (?, ?, ?)")
          .run(pluginApprovedShaKey(id), pluginApprovedVersionKey(id), pluginEnabledSeqKey(id));
        sql.get("DELETE FROM plugins WHERE id = ?").run(id);
      });
    },
  };
}

export function createPluginKvRepo(sql: Statements): PluginKvRepo {
  return {
    get(pluginId, key) {
      const row = sql
        .get("SELECT value_json FROM plugin_kv WHERE plugin_id = ? AND key = ?")
        .get(pluginId, key);
      return row === undefined ? undefined : (JSON.parse(String(row.value_json)) as unknown);
    },
    set(pluginId, key, value) {
      // JSON has no `undefined`: setting it removes the key, as reading a missing key yields it.
      if (value === undefined) {
        sql.get("DELETE FROM plugin_kv WHERE plugin_id = ? AND key = ?").run(pluginId, key);
        return;
      }
      sql
        .get(
          `INSERT INTO plugin_kv (plugin_id, key, value_json) VALUES (?, ?, ?)
           ON CONFLICT (plugin_id, key) DO UPDATE SET value_json = excluded.value_json`,
        )
        .run(pluginId, key, JSON.stringify(value));
    },
    delete(pluginId, key) {
      sql.get("DELETE FROM plugin_kv WHERE plugin_id = ? AND key = ?").run(pluginId, key);
    },
    list(pluginId, prefix = "") {
      return sql
        .get(
          "SELECT key FROM plugin_kv WHERE plugin_id = ? AND substr(key, 1, length(?)) = ? ORDER BY key",
        )
        .all(pluginId, prefix, prefix)
        .map((row) => String(row.key));
    },
    clear(pluginId) {
      sql.get("DELETE FROM plugin_kv WHERE plugin_id = ?").run(pluginId);
    },
  };
}
