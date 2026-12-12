// @ts-check
/**
 * The index of the Sessions plugin: a SQLite file below the fctry home with the metadata of every
 * harness session read (`sessions`, `models`), how far each log was read (`files`, `sources`) and
 * a copy of what fctry knows about projects, tasks and its own sessions (`projects`, `tasks`,
 * `fsessions`). Attribution, stats and the list run on it; nothing here holds message text.
 */
import { mkdirSync } from "node:fs";
import { basename, dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const DAY = 86_400_000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS files (
  path TEXT PRIMARY KEY,
  harness TEXT NOT NULL,
  mtime REAL NOT NULL,
  size INTEGER NOT NULL,
  offset INTEGER NOT NULL,
  state TEXT
);
CREATE TABLE IF NOT EXISTS sources (
  path TEXT PRIMARY KEY,
  stamp TEXT NOT NULL,
  watermark INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  key TEXT PRIMARY KEY,
  harness TEXT NOT NULL,
  id TEXT NOT NULL,
  parent_id TEXT,
  cwd TEXT,
  branch TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  input INTEGER NOT NULL,
  output INTEGER NOT NULL,
  cache INTEGER NOT NULL,
  cost REAL,
  fctry_tools TEXT NOT NULL,
  task_hint TEXT,
  root_key TEXT,
  project_id TEXT,
  factory INTEGER NOT NULL DEFAULT 0,
  rule TEXT,
  task_id TEXT
);
CREATE INDEX IF NOT EXISTS sessions_harness_id ON sessions (harness, id);
CREATE INDEX IF NOT EXISTS sessions_started ON sessions (started_at);
CREATE TABLE IF NOT EXISTS models (
  key TEXT NOT NULL,
  model TEXT NOT NULL,
  input INTEGER NOT NULL,
  output INTEGER NOT NULL,
  cache INTEGER NOT NULL,
  cost REAL,
  PRIMARY KEY (key, model)
);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  repo TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  worktree TEXT,
  status TEXT NOT NULL,
  merged INTEGER NOT NULL,
  needs_human INTEGER NOT NULL,
  reviews INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS fsessions (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  harness TEXT,
  cwd TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT
);
`;

/** @typedef {import("./readers.mjs").Session} Session */
/** @typedef {import("./readers.mjs").Meta} Meta */

/** Opens (and creates) the index at `file`. */
export function openIndex(/** @type {string} */ file) {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 2000;");
  db.exec(SCHEMA);
  return db;
}

/**
 * A path as attribution compares it: without a trailing slash, and macOS's `/private/var` and
 * `/private/tmp` as `/var` and `/tmp` (a repository registered through one is reached through both).
 */
export function normPath(/** @type {string | null | undefined} */ path) {
  if (typeof path !== "string" || path === "") return null;
  let out = path.length > 1 ? path.replace(/\/+$/, "") : path;
  if (/^\/private\/(?:var|tmp)(?:\/|$)/.test(out)) out = out.slice("/private".length);
  return out;
}

/** fctry's harness labels (`claude`, `claude-code`, `Codex CLI`) as reader ids. */
export function harnessId(/** @type {string | null | undefined} */ label) {
  if (typeof label !== "string") return null;
  const text = label.toLowerCase();
  for (const id of ["opencode", "codex", "claude", "omp", "cursor", "gemini"]) {
    if (text.includes(id)) return id;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Logs
// ---------------------------------------------------------------------------------------------

/**
 * @typedef {object} FileRow
 * @property {string} path
 * @property {string} harness
 * @property {number} mtime
 * @property {number} size
 * @property {number} offset
 * @property {string | null} state
 */

/** @returns {FileRow | undefined} */
export function fileRow(/** @type {DatabaseSync} */ db, /** @type {string} */ path) {
  return /** @type {FileRow | undefined} */ (
    db.prepare("SELECT * FROM files WHERE path = ?").get(path)
  );
}

/** Stores how far a log was read and the metadata so far (null: nothing more to keep). */
export function saveFile(/** @type {DatabaseSync} */ db, /** @type {FileRow} */ row) {
  db.prepare(
    `INSERT INTO files (path, harness, mtime, size, offset, state)
     VALUES (:path, :harness, :mtime, :size, :offset, :state)
     ON CONFLICT (path) DO UPDATE SET harness = :harness, mtime = :mtime, size = :size,
       offset = :offset, state = :state`,
  ).run({ ...row });
}

/** Forgets the logs below the given paths that no scan finds any more; their sessions stay. */
export function forgetFiles(
  /** @type {DatabaseSync} */ db,
  /** @type {string} */ harness,
  /** @type {Set<string>} */ seen,
) {
  const rows = /** @type {{ path: string }[]} */ (
    db.prepare("SELECT path FROM files WHERE harness = ?").all(harness)
  );
  const drop = db.prepare("DELETE FROM files WHERE path = ?");
  for (const { path } of rows) if (!seen.has(path)) drop.run(path);
}

/** The read position of an OpenCode database. */
export function sourceRow(/** @type {DatabaseSync} */ db, /** @type {string} */ path) {
  return /** @type {{ stamp: string, watermark: number } | undefined} */ (
    db.prepare("SELECT stamp, watermark FROM sources WHERE path = ?").get(path)
  );
}

export function saveSource(
  /** @type {DatabaseSync} */ db,
  /** @type {string} */ path,
  /** @type {string} */ stamp,
  /** @type {number} */ watermark,
) {
  db.prepare(
    `INSERT INTO sources (path, stamp, watermark) VALUES (?, ?, ?)
     ON CONFLICT (path) DO UPDATE SET stamp = excluded.stamp, watermark = excluded.watermark`,
  ).run(path, stamp, watermark);
}

/** Stores one session under `key`, replacing what an earlier read of it stored. */
export function saveSession(
  /** @type {DatabaseSync} */ db,
  /** @type {string} */ key,
  /** @type {string} */ harness,
  /** @type {Session} */ session,
) {
  let input = 0;
  let output = 0;
  let cache = 0;
  /** @type {number | null} */
  let modelCost = null;
  for (const usage of Object.values(session.models)) {
    input += usage.input;
    output += usage.output;
    cache += usage.cache;
    if (usage.cost !== null) modelCost = (modelCost ?? 0) + usage.cost;
  }
  db.prepare(
    `INSERT INTO sessions (key, harness, id, parent_id, cwd, branch, started_at, ended_at,
       input, output, cache, cost, fctry_tools, task_hint)
     VALUES (:key, :harness, :id, :parentId, :cwd, :branch, :startedAt, :endedAt,
       :input, :output, :cache, :cost, :tools, :taskHint)
     ON CONFLICT (key) DO UPDATE SET harness = :harness, id = :id, parent_id = :parentId,
       cwd = :cwd, branch = :branch, started_at = :startedAt, ended_at = :endedAt,
       input = :input, output = :output, cache = :cache, cost = :cost, fctry_tools = :tools,
       task_hint = :taskHint`,
  ).run({
    key,
    harness,
    id: session.id,
    parentId: session.parentId,
    cwd: session.cwd,
    branch: session.branch,
    startedAt: session.startedAt,
    endedAt: session.endedAt,
    input,
    output,
    cache,
    cost: session.cost ?? modelCost,
    tools: session.fctryTools.join(","),
    taskHint: session.taskHint,
  });
  db.prepare("DELETE FROM models WHERE key = ?").run(key);
  const insert = db.prepare(
    "INSERT INTO models (key, model, input, output, cache, cost) VALUES (?, ?, ?, ?, ?, ?)",
  );
  for (const [model, usage] of Object.entries(session.models)) {
    insert.run(key, model, usage.input, usage.output, usage.cache, usage.cost);
  }
}

/**
 * Deletes what is older than `cutoff` (epoch ms): the sessions that ended before it, the read
 * positions of logs last changed before it (a scan no longer reads them; one that changes again is
 * read from the start), and the metadata kept of a log whose session ended before it, so a log
 * that grows again is read from the start instead of on from expired metadata. A log still being
 * read in parts (stamp -1) keeps its metadata until it is read through. Answers how many sessions.
 */
export function prune(/** @type {DatabaseSync} */ db, /** @type {number} */ cutoff) {
  const iso = new Date(cutoff).toISOString();
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM models WHERE key IN (SELECT key FROM sessions WHERE ended_at < ?)").run(
      iso,
    );
    const pruned = Number(db.prepare("DELETE FROM sessions WHERE ended_at < ?").run(iso).changes);
    db.prepare("DELETE FROM files WHERE mtime >= 0 AND mtime < ?").run(cutoff);
    db.prepare(
      `UPDATE files SET state = NULL WHERE mtime >= 0 AND state IS NOT NULL
         AND CASE WHEN json_valid(state) THEN json_extract(state, '$.endedAt') END < ?`,
    ).run(iso);
    db.exec("COMMIT");
    return pruned;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------
// fctry's side
// ---------------------------------------------------------------------------------------------

/**
 * @typedef {object} FactoryTask
 * @property {string} id
 * @property {string} projectId
 * @property {string | null} worktree
 * @property {string} status
 * @property {boolean} merged
 * @property {boolean} needsHuman
 * @property {number} reviews
 * @property {string} updatedAt
 * @property {{ id: string, harness: string | null, cwd: string | null, startedAt: string, endedAt: string | null }[]} sessions
 */

export function replaceProjects(
  /** @type {DatabaseSync} */ db,
  /** @type {{ id: string, name: string, repoPath: string }[]} */ projects,
) {
  db.exec("DELETE FROM projects");
  const insert = db.prepare("INSERT INTO projects (id, name, repo) VALUES (?, ?, ?)");
  for (const project of projects) insert.run(project.id, project.name, project.repoPath);
}

/** When each known task was last updated, to fetch only the changed ones. */
export function taskStamps(/** @type {DatabaseSync} */ db) {
  const rows = /** @type {{ id: string, updated_at: string }[]} */ (
    db.prepare("SELECT id, updated_at FROM tasks").all()
  );
  return new Map(rows.map((row) => [row.id, row.updated_at]));
}

export function saveTask(/** @type {DatabaseSync} */ db, /** @type {FactoryTask} */ task) {
  db.prepare(
    `INSERT INTO tasks (id, project_id, worktree, status, merged, needs_human, reviews, updated_at)
     VALUES (:id, :projectId, :worktree, :status, :merged, :needsHuman, :reviews, :updatedAt)
     ON CONFLICT (id) DO UPDATE SET project_id = :projectId, worktree = :worktree,
       status = :status, merged = :merged, needs_human = :needsHuman, reviews = :reviews,
       updated_at = :updatedAt`,
  ).run({
    id: task.id,
    projectId: task.projectId,
    worktree: task.worktree,
    status: task.status,
    merged: task.merged ? 1 : 0,
    needsHuman: task.needsHuman ? 1 : 0,
    reviews: task.reviews,
    updatedAt: task.updatedAt,
  });
  db.prepare("DELETE FROM fsessions WHERE task_id = ?").run(task.id);
  const insert = db.prepare(
    "INSERT OR REPLACE INTO fsessions (id, task_id, harness, cwd, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  for (const session of task.sessions) {
    insert.run(
      session.id,
      task.id,
      session.harness,
      session.cwd,
      session.startedAt,
      session.endedAt,
    );
  }
}

/** Drops the tasks fctry no longer lists. */
export function keepTasks(/** @type {DatabaseSync} */ db, /** @type {Set<string>} */ ids) {
  const rows = /** @type {{ id: string }[]} */ (db.prepare("SELECT id FROM tasks").all());
  for (const { id } of rows) {
    if (ids.has(id)) continue;
    db.prepare("DELETE FROM fsessions WHERE task_id = ?").run(id);
    db.prepare("DELETE FROM tasks WHERE id = ?").run(id);
  }
}

// ---------------------------------------------------------------------------------------------
// Attribution
// ---------------------------------------------------------------------------------------------

/**
 * A path and the directories above it, nearest first: `/a/b/c`, `/a/b`, `/a`; the directories
 * `path` is, or is below.
 * @param {string} path
 */
function* upward(path) {
  let current = path;
  for (;;) {
    yield current;
    const slash = current.lastIndexOf("/");
    if (slash <= 0) return;
    current = current.slice(0, slash);
  }
}

/**
 * The fctry sessions of one harness and directory, by start, with the latest end up to each, to
 * find an overlapping one without walking all.
 * @typedef {object} Spans
 * @property {{ taskId: string, start: number, end: number }[]} items
 * @property {number[]} reach  `reach[i]`: the latest end of `items[0..i]`
 */

/**
 * The latest-starting fctry session of `spans` that overlaps `[start, end]`, or undefined.
 * @param {Spans} spans
 * @param {number} start
 * @param {number} end
 */
function overlapping(spans, start, end) {
  const { items, reach } = spans;
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (/** @type {(typeof items)[number]} */ (items[middle]).start <= end) low = middle + 1;
    else high = middle;
  }
  for (let index = low - 1; index >= 0; index -= 1) {
    if (/** @type {number} */ (reach[index]) < start) return undefined;
    const item = /** @type {(typeof items)[number]} */ (items[index]);
    if (item.end >= start) return item;
  }
  return undefined;
}

/**
 * Decides for every session its project and whether it ran through the factory, by the first
 * rule that holds:
 *   `worktree`  its directory is a task worktree (`<repo>-worktrees/<task>` or a task's
 *               recorded worktree), or below one;
 *   `overlap`   a fctry session of the same harness and directory overlaps it in time;
 *   `mcp`       its log shows calls of fctry MCP tools.
 * A session belongs to a project when its directory is the repository, below it, or a task
 * worktree of it. A subagent's session takes its root session's answer. Every session is decided
 * again on each call, so changed projects, tasks and fctry sessions move it, but by lookups along
 * its directory's path, and only a changed answer is written.
 * @param {DatabaseSync} db
 * @param {number} now  epoch ms, the end of a fctry session still open
 */
export function attribute(db, now) {
  const projects = /** @type {{ id: string, repo: string }[]} */ (
    db.prepare("SELECT id, repo FROM projects").all()
  );
  const tasks = /** @type {{ id: string, project_id: string, worktree: string | null }[]} */ (
    db.prepare("SELECT id, project_id, worktree FROM tasks").all()
  );
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  /** The project of each repository and of each `<repo>-worktrees` directory; the first wins. */
  /** @type {Map<string, string>} */
  const projectByRepo = new Map();
  /** @type {Map<string, string>} */
  const projectByWorktrees = new Map();
  /** @type {Map<string, string>} */
  const repoOf = new Map();
  for (const project of projects) {
    const repo = normPath(project.repo);
    if (repo === null) continue;
    repoOf.set(project.id, repo);
    if (!projectByRepo.has(repo)) projectByRepo.set(repo, project.id);
    const worktrees = `${dirname(repo)}/${basename(repo)}-worktrees`;
    if (!projectByWorktrees.has(worktrees)) projectByWorktrees.set(worktrees, project.id);
  }
  /** The task of each recorded worktree; the first wins. */
  /** @type {Map<string, (typeof tasks)[number]>} */
  const taskByWorktree = new Map();
  for (const task of tasks) {
    const worktree = normPath(task.worktree);
    if (worktree !== null && !taskByWorktree.has(worktree)) taskByWorktree.set(worktree, task);
  }

  /** The fctry sessions by harness and directory. */
  /** @type {Map<string, Spans>} */
  const spansOf = new Map();
  const fsessions =
    /** @type {{ task_id: string, harness: string | null, cwd: string | null, started_at: string, ended_at: string | null }[]} */ (
      db.prepare("SELECT task_id, harness, cwd, started_at, ended_at FROM fsessions").all()
    );
  for (const row of fsessions) {
    const harness = harnessId(row.harness);
    const task = taskById.get(row.task_id);
    const cwd = normPath(row.cwd ?? task?.worktree ?? repoOf.get(task?.project_id ?? "") ?? null);
    const start = Date.parse(row.started_at);
    const end = row.ended_at === null ? now : Date.parse(row.ended_at);
    if (harness === null || cwd === null || Number.isNaN(start) || Number.isNaN(end)) continue;
    const key = `${harness}\u0000${cwd}`;
    let spans = spansOf.get(key);
    if (spans === undefined) {
      spans = { items: [], reach: [] };
      spansOf.set(key, spans);
    }
    spans.items.push({ taskId: row.task_id, start, end });
  }
  for (const spans of spansOf.values()) {
    spans.items.sort((a, b) => a.start - b.start);
    let reach = -Infinity;
    for (const item of spans.items) {
      reach = Math.max(reach, item.end);
      spans.reach.push(reach);
    }
  }

  /** @typedef {{ projectId: string | null, taskId: string | null, inWorktree: boolean }} Place */
  /** @param {string} cwd @returns {Place} */
  const locate = (cwd) => {
    for (const dir of upward(cwd)) {
      const task = taskByWorktree.get(dir);
      if (task !== undefined) {
        return { projectId: task.project_id, taskId: task.id, inWorktree: true };
      }
    }
    for (const dir of upward(cwd)) {
      if (dir === cwd) continue;
      const projectId = projectByWorktrees.get(dir);
      if (projectId === undefined) continue;
      const segment = cwd.slice(dir.length + 1).split("/")[0] ?? "";
      return { projectId, taskId: taskById.has(segment) ? segment : null, inWorktree: true };
    }
    for (const dir of upward(cwd)) {
      const projectId = projectByRepo.get(dir);
      if (projectId !== undefined) return { projectId, taskId: null, inWorktree: false };
    }
    return { projectId: null, taskId: null, inWorktree: false };
  };
  /** @type {Map<string, Place>} */
  const places = new Map();
  /** @param {string | null} cwd @returns {Place} */
  const place = (cwd) => {
    if (cwd === null) return { projectId: null, taskId: null, inWorktree: false };
    let found = places.get(cwd);
    if (found === undefined) {
      found = locate(cwd);
      places.set(cwd, found);
    }
    return found;
  };

  /**
   * @typedef {{ key: string, harness: string, id: string, parent_id: string | null, cwd: string | null, started_at: string, ended_at: string, fctry_tools: string, task_hint: string | null, root_key: string | null, project_id: string | null, factory: number, rule: string | null, task_id: string | null }} Row
   */
  const rows = /** @type {Row[]} */ (
    db
      .prepare(
        `SELECT key, harness, id, parent_id, cwd, started_at, ended_at, fctry_tools, task_hint,
           root_key, project_id, factory, rule, task_id FROM sessions`,
      )
      .all()
  );
  const byId = new Map(rows.map((row) => [`${row.harness}\u0000${row.id}`, row]));
  /** @param {Row} row */
  const rootOf = (row) => {
    let current = row;
    for (let hops = 0; hops < 16 && current.parent_id !== null; hops += 1) {
      const parent = byId.get(`${current.harness}\u0000${current.parent_id}`);
      if (parent === undefined || parent === current) break;
      current = parent;
    }
    return current;
  };
  /** @param {Row} row */
  const decide = (row) => {
    const cwd = normPath(row.cwd);
    const where = place(cwd);
    if (where.inWorktree) {
      return { projectId: where.projectId, factory: true, rule: "worktree", taskId: where.taskId };
    }
    const start = Date.parse(row.started_at);
    const end = Date.parse(row.ended_at);
    if (cwd !== null && !Number.isNaN(start) && !Number.isNaN(end)) {
      for (const dir of upward(cwd)) {
        const spans = spansOf.get(`${row.harness}\u0000${dir}`);
        const fsession = spans === undefined ? undefined : overlapping(spans, start, end);
        if (fsession === undefined) continue;
        const task = taskById.get(fsession.taskId);
        return {
          projectId: where.projectId ?? task?.project_id ?? null,
          factory: true,
          rule: "overlap",
          taskId: fsession.taskId,
        };
      }
    }
    if (row.fctry_tools !== "") {
      const task = row.task_hint === null ? undefined : taskById.get(row.task_hint);
      return {
        projectId: where.projectId ?? task?.project_id ?? null,
        factory: true,
        rule: "mcp",
        taskId: task?.id ?? null,
      };
    }
    return { projectId: where.projectId, factory: false, rule: null, taskId: null };
  };
  /** @type {Map<string, ReturnType<typeof decide>>} */
  const answers = new Map();
  /** @type {[string, string | null, number, string | null, string | null, string][]} */
  const changed = [];
  for (const row of rows) {
    const root = rootOf(row);
    let answer = answers.get(root.key);
    if (answer === undefined) {
      answer = decide(root);
      answers.set(root.key, answer);
    }
    const factory = answer.factory ? 1 : 0;
    if (
      row.root_key === root.key &&
      row.project_id === answer.projectId &&
      row.factory === factory &&
      row.rule === answer.rule &&
      row.task_id === answer.taskId
    ) {
      continue;
    }
    changed.push([root.key, answer.projectId, factory, answer.rule, answer.taskId, row.key]);
  }
  if (changed.length === 0) return;
  const update = db.prepare(
    "UPDATE sessions SET root_key = ?, project_id = ?, factory = ?, rule = ?, task_id = ? WHERE key = ?",
  );
  db.exec("BEGIN");
  try {
    for (const values of changed) update.run(...values);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------
// Reading the index
// ---------------------------------------------------------------------------------------------

/**
 * Totals of a group of sessions. `cost` sums the sessions whose log reports one; `costSessions`
 * says how many those are.
 * @typedef {object} Totals
 * @property {number} sessions
 * @property {number} ms
 * @property {number} tokens  input and output, without cache reads and writes
 * @property {number} cacheTokens
 * @property {number | null} cost
 * @property {number} costSessions
 */

/** @returns {Totals} */
const zero = () => ({ sessions: 0, ms: 0, tokens: 0, cacheTokens: 0, cost: null, costSessions: 0 });

/**
 * @typedef {object} Root
 * @property {string} key
 * @property {string} harness
 * @property {string} id
 * @property {string | null} cwd
 * @property {string | null} branch
 * @property {string} startedAt
 * @property {string} endedAt
 * @property {string | null} projectId
 * @property {boolean} factory
 * @property {string | null} rule
 * @property {string | null} taskId
 * @property {string[]} fctryTools
 * @property {number} input
 * @property {number} output
 * @property {number} cache
 * @property {number | null} cost
 * @property {{ model: string, input: number, output: number, cache: number, cost: number | null }[]} models  most tokens first
 */

/**
 * The root sessions that started in the period, each with its subagents' tokens, cost and models
 * added in. Sessions outside every registered project are included with `projectId` null.
 * @param {DatabaseSync} db
 * @param {{ since: string, projectId?: string | undefined, harness?: string | undefined }} filter
 * @returns {Root[]}
 */
export function roots(db, { since, projectId, harness }) {
  const params = /** @type {Record<string, string>} */ ({ since });
  let where = "s.key = s.root_key AND s.started_at >= :since";
  if (projectId !== undefined) {
    where += " AND s.project_id = :projectId";
    params.projectId = projectId;
  }
  if (harness !== undefined) {
    where += " AND s.harness = :harness";
    params.harness = harness;
  }
  const rows = /** @type {any[]} */ (
    db
      .prepare(
        `SELECT s.key, s.harness, s.id, s.cwd, s.branch, s.started_at, s.project_id,
           (SELECT max(c.ended_at) FROM sessions c WHERE c.root_key = s.key) AS ended_at,
           s.factory, s.rule, s.task_id,
           (SELECT group_concat(c.fctry_tools) FROM sessions c WHERE c.root_key = s.key) AS tools,
           (SELECT sum(c.input) FROM sessions c WHERE c.root_key = s.key) AS input,
           (SELECT sum(c.output) FROM sessions c WHERE c.root_key = s.key) AS output,
           (SELECT sum(c.cache) FROM sessions c WHERE c.root_key = s.key) AS cache,
           (SELECT sum(c.cost) FROM sessions c WHERE c.root_key = s.key) AS cost
         FROM sessions s WHERE ${where}
         ORDER BY s.started_at DESC`,
      )
      .all(params)
  );
  const models =
    /** @type {{ root_key: string, model: string, input: number, output: number, cache: number, cost: number | null }[]} */ (
      db
        .prepare(
          `SELECT s.root_key, m.model, sum(m.input) AS input, sum(m.output) AS output,
           sum(m.cache) AS cache, sum(m.cost) AS cost
         FROM models m JOIN sessions s ON s.key = m.key
         WHERE s.root_key IN (SELECT key FROM sessions s WHERE ${where})
         GROUP BY s.root_key, m.model`,
        )
        .all(params)
    );
  /** @type {Map<string, Root["models"]>} */
  const modelsOf = new Map();
  for (const row of models) {
    const list = modelsOf.get(row.root_key) ?? [];
    list.push({
      model: row.model,
      input: row.input,
      output: row.output,
      cache: row.cache,
      cost: row.cost,
    });
    modelsOf.set(row.root_key, list);
  }
  return rows.map((row) => ({
    key: row.key,
    harness: row.harness,
    id: row.id,
    cwd: row.cwd,
    branch: row.branch,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    projectId: row.project_id,
    factory: row.factory === 1,
    rule: row.rule,
    taskId: row.task_id,
    fctryTools: [
      ...new Set(
        String(row.tools ?? "")
          .split(",")
          .filter(Boolean),
      ),
    ].sort(),
    input: row.input ?? 0,
    output: row.output ?? 0,
    cache: row.cache ?? 0,
    cost: row.cost,
    models: (modelsOf.get(row.key) ?? []).sort(
      (a, b) => b.input + b.output - (a.input + a.output) || a.model.localeCompare(b.model),
    ),
  }));
}

/** Adds one session to totals. */
function add(
  /** @type {Totals} */ totals,
  /** @type {number} */ ms,
  /** @type {number} */ tokens,
  /** @type {number} */ cache,
  /** @type {number | null} */ cost,
) {
  totals.sessions += 1;
  totals.ms += ms;
  totals.tokens += tokens;
  totals.cacheTokens += cache;
  if (cost !== null) {
    totals.cost = (totals.cost ?? 0) + cost;
    totals.costSessions += 1;
  }
}

/** The share of `factory` in `factory + direct`; null without either. */
export const share = (/** @type {number} */ factory, /** @type {number} */ direct) =>
  factory + direct === 0 ? null : factory / (factory + direct);

/** A session's wall time: from its first record to the last one of it or its subagents. */
const wall = (/** @type {Root} */ root) =>
  Math.max(0, Date.parse(root.endedAt) - Date.parse(root.startedAt));

/**
 * @typedef {object} Split
 * @property {Totals} factory
 * @property {Totals} direct
 * @property {number | null} share
 */

/** @returns {Split} */
const split = () => ({ factory: zero(), direct: zero(), share: null });

/**
 * The stats of a period. Only sessions in registered projects count; the ones outside are only
 * counted. A session counts once for its harness and once for each model it used (a model row
 * holds that model's tokens and cost only), so model rows may add up to more sessions than
 * their harness.
 * @param {DatabaseSync} db
 * @param {{ days: number, projectId?: string | undefined, now: number }} options
 */
export function stats(db, { days, projectId, now }) {
  const since = new Date(now - days * DAY).toISOString();
  const all = roots(db, { since, projectId });
  const inProjects = all.filter((root) => root.projectId !== null);
  const total = split();
  /** @type {Map<string, Split & { models: Map<string, Split> }>} */
  const harnesses = new Map();
  /** @type {Map<string, { factory: number, direct: number }>} */
  const daily = new Map();
  for (let day = days - 1; day >= 0; day -= 1) {
    daily.set(new Date(now - day * DAY).toISOString().slice(0, 10), { factory: 0, direct: 0 });
  }
  for (const root of inProjects) {
    const side = root.factory ? "factory" : "direct";
    const ms = wall(root);
    add(total[side], ms, root.input + root.output, root.cache, root.cost);
    const harness = harnesses.get(root.harness) ?? { ...split(), models: new Map() };
    harnesses.set(root.harness, harness);
    add(harness[side], ms, root.input + root.output, root.cache, root.cost);
    for (const model of root.models) {
      const row = harness.models.get(model.model) ?? split();
      harness.models.set(model.model, row);
      add(row[side], ms, model.input + model.output, model.cache, model.cost);
    }
    const date = daily.get(root.startedAt.slice(0, 10));
    if (date !== undefined) date[side] += 1;
  }
  total.share = share(total.factory.sessions, total.direct.sessions);
  const rows = [...harnesses.entries()]
    .map(([id, harness]) => ({
      harness: id,
      factory: harness.factory,
      direct: harness.direct,
      share: share(harness.factory.sessions, harness.direct.sessions),
      models: [...harness.models.entries()]
        .map(([model, row]) => ({
          model,
          factory: row.factory,
          direct: row.direct,
          share: share(row.factory.sessions, row.direct.sessions),
        }))
        .sort(
          (a, b) =>
            b.factory.sessions + b.direct.sessions - (a.factory.sessions + a.direct.sessions) ||
            a.model.localeCompare(b.model),
        ),
    }))
    .sort(
      (a, b) =>
        b.factory.sessions + b.direct.sessions - (a.factory.sessions + a.direct.sessions) ||
        a.harness.localeCompare(b.harness),
    );
  return {
    days,
    projectId: projectId ?? null,
    since,
    total,
    outside: all.length - inProjects.length,
    harnesses: rows,
    outcomes: outcomes(db, inProjects),
    daily: [...daily.entries()].map(([date, counts]) => ({
      date,
      factory: counts.factory,
      direct: counts.direct,
      share: share(counts.factory, counts.direct),
    })),
  };
}

/**
 * What became of the tasks the factory sessions of each harness worked on: how many there were,
 * how many merged, how many stopped and needed a human, and the reviews per reviewed task.
 * @param {DatabaseSync} db
 * @param {Root[]} sessions
 */
function outcomes(db, sessions) {
  const tasks = new Map(
    /** @type {{ id: string, status: string, merged: number, needs_human: number, reviews: number }[]} */ (
      db.prepare("SELECT id, status, merged, needs_human, reviews FROM tasks").all()
    ).map((task) => [task.id, task]),
  );
  /** @type {Map<string, Set<string>>} */
  const byHarness = new Map();
  for (const session of sessions) {
    if (!session.factory || session.taskId === null || !tasks.has(session.taskId)) continue;
    const set = byHarness.get(session.harness) ?? new Set();
    set.add(session.taskId);
    byHarness.set(session.harness, set);
  }
  return [...byHarness.entries()]
    .map(([harness, ids]) => {
      let merged = 0;
      let done = 0;
      let neededHuman = 0;
      let reviewed = 0;
      let reviews = 0;
      for (const id of ids) {
        const task = /** @type {NonNullable<ReturnType<typeof tasks.get>>} */ (tasks.get(id));
        if (task.merged === 1) merged += 1;
        if (task.status === "done") done += 1;
        if (task.needs_human === 1) neededHuman += 1;
        if (task.reviews > 0) {
          reviewed += 1;
          reviews += task.reviews;
        }
      }
      return {
        harness,
        tasks: ids.size,
        merged,
        done,
        neededHuman,
        reviewRounds: reviewed === 0 ? null : reviews / reviewed,
      };
    })
    .sort((a, b) => b.tasks - a.tasks || a.harness.localeCompare(b.harness));
}

/**
 * One page of sessions in registered projects, newest first.
 * @param {DatabaseSync} db
 * @param {{ days: number, projectId?: string | undefined, harness?: string | undefined, factory?: boolean | undefined, offset: number, limit: number, now: number }} options
 */
export function list(db, { days, projectId, harness, factory, offset, limit, now }) {
  const since = new Date(now - days * DAY).toISOString();
  const names = new Map(
    /** @type {{ id: string, name: string }[]} */ (
      db.prepare("SELECT id, name FROM projects").all()
    ).map((project) => [project.id, project.name]),
  );
  const all = roots(db, { since, projectId, harness }).filter(
    (root) => root.projectId !== null && (factory === undefined || root.factory === factory),
  );
  return {
    total: all.length,
    offset,
    sessions: all.slice(offset, offset + limit).map((root) => ({
      harness: root.harness,
      id: root.id,
      startedAt: root.startedAt,
      endedAt: root.endedAt,
      durationMs: wall(root),
      model: root.models[0]?.model ?? null,
      models: root.models.map((model) => model.model),
      projectId: root.projectId,
      projectName: names.get(/** @type {string} */ (root.projectId)) ?? root.projectId,
      cwd: root.cwd,
      branch: root.branch,
      factory: root.factory,
      rule: root.rule,
      taskId: root.taskId,
      fctryTools: root.fctryTools,
      tokens: root.input + root.output,
      cacheTokens: root.cache,
      cost: root.cost,
    })),
  };
}

/** How many sessions the index holds, per harness. */
export function counts(/** @type {DatabaseSync} */ db) {
  return /** @type {{ harness: string, sessions: number }[]} */ (
    db
      .prepare(
        "SELECT harness, count(*) AS sessions FROM sessions WHERE key = root_key GROUP BY harness",
      )
      .all()
  );
}
