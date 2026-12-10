// @ts-check
/**
 * The harness log readers of the Sessions plugin: one adapter per harness, each turning a log into
 * the metadata of one session and nothing else: ids, working directory, git branch, start and
 * end, models with their token counts and cost, and the names of the fctry MCP tools it called.
 * Prompt, response and tool text is read only to find those fields and is never kept.
 *
 * JSONL logs are read line by line from where the last scan stopped, at most `capBytes` per file
 * and scan; a line without its newline yet (a log being written, or cut off) waits for the next
 * scan, an unparsable or unknown record is skipped. Codex's `.jsonl.zst` logs cannot be resumed
 * and are read whole whenever they change. OpenCode keeps a SQLite database, read with SQL.
 */
import { createReadStream } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createZstdDecompress } from "node:zlib";

/** The harnesses with a reader, in the order the view lists them. */
export const HARNESSES = /** @type {const} */ (["claude", "codex", "omp", "opencode"]);
/** @typedef {(typeof HARNESSES)[number]} Harness */

/** What the view and the docs call each harness. */
export const HARNESS_NAMES = /** @type {Record<string, string>} */ ({
  claude: "Claude Code",
  codex: "Codex",
  omp: "omp",
  opencode: "OpenCode",
  cursor: "Cursor",
  gemini: "Gemini CLI",
});

/** Harnesses fctry works with whose logs no reader understands yet. */
export const NOT_READ = ["cursor", "gemini"];

/** Where each harness keeps its logs, below the user's home directory. */
export const DEFAULT_DIRS = /** @type {Record<Harness, string[]>} */ ({
  claude: [".claude/projects"],
  codex: [".codex/sessions", ".codex/archived_sessions"],
  omp: [".omp/agent/sessions"],
  opencode: [".local/share/opencode"],
});

/** A line longer than this is skipped unread. */
const MAX_LINE_BYTES = 32 * 1024 * 1024;
/** Tool arguments longer than this are not parsed for a task id. */
const MAX_ARGUMENTS = 4096;
/** How deep discovery walks below a log directory. */
const MAX_DEPTH = 6;
/** A task id as fctry makes them (`B-14`); anything else in an `id` argument is ignored. */
const TASK_ID = /^[A-Za-z][A-Za-z0-9]{0,15}-[0-9]{1,9}$/;
/**
 * A fctry MCP tool as each harness names it: `mcp__fctry__task_start` (Claude Code, Codex),
 * `mcp__plugin_fctry_fctry__task_start` (Claude Code plugin), `mcp__fctry_task_start` (omp),
 * `fctry_task_start` (OpenCode). The group is the tool.
 */
const FCTRY_TOOL = /^(?:mcp__(?:plugin_fctry_)?fctry_{1,2}|fctry_)([a-z][a-z0-9_]*)$/;
/** A Codex tool namespace of the fctry MCP server. */
const FCTRY_NAMESPACE = /^mcp__fctry_*$/;

/**
 * Tokens and cost of one model in one session. `input` is uncached input, `cache` cache reads
 * and writes; `cost` is null when the log has none.
 * @typedef {object} Usage
 * @property {number} input
 * @property {number} output
 * @property {number} cache
 * @property {number | null} cost
 */

/**
 * What a reader keeps of one log while it reads: metadata only. Serialised between scans so a
 * growing log is read on from its offset.
 * @typedef {object} Meta
 * @property {string | null} id
 * @property {string | null} parentId
 * @property {string | null} cwd
 * @property {string | null} branch
 * @property {string | null} startedAt
 * @property {string | null} endedAt
 * @property {Record<string, Usage>} models
 * @property {number | null} cost  the session's total as the harness reports it, if it does
 * @property {string[]} fctryTools
 * @property {string | null} taskHint
 * @property {{ id: string, model: string, input: number, output: number, cache: number } | null} pending
 * @property {Record<string, string>} turns  Codex: turn id to model
 * @property {string | null} model  Codex: the model of the current turn
 * @property {Usage | null} totals  Codex: the last cumulative token count
 * @property {boolean} perTurn  Codex: whether per-response usage records were seen
 */

/** @returns {Meta} */
export function emptyMeta() {
  return {
    id: null,
    parentId: null,
    cwd: null,
    branch: null,
    startedAt: null,
    endedAt: null,
    models: {},
    cost: null,
    fctryTools: [],
    taskHint: null,
    pending: null,
    turns: {},
    model: null,
    totals: null,
    perTurn: false,
  };
}

/**
 * The session one log describes, ready to store: null when the log is not a session.
 * @typedef {object} Session
 * @property {string} id
 * @property {string | null} parentId
 * @property {string | null} cwd
 * @property {string | null} branch
 * @property {string} startedAt
 * @property {string} endedAt
 * @property {Record<string, Usage>} models
 * @property {number | null} cost
 * @property {string[]} fctryTools
 * @property {string | null} taskHint
 */

/** The fctry tool a tool name stands for, or null. */
export function fctryTool(/** @type {unknown} */ name) {
  if (typeof name !== "string") return null;
  return FCTRY_TOOL.exec(name)?.[1] ?? null;
}

/** @param {unknown} value */
const num = (value) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
/** @param {unknown} value */
const str = (value) => (typeof value === "string" && value !== "" ? value : null);

/** Widens the session's time span by one record's time (an ISO string or epoch milliseconds). */
function stamp(/** @type {Meta} */ meta, /** @type {unknown} */ value) {
  let iso = null;
  if (typeof value === "string") {
    const ms = Date.parse(value);
    if (!Number.isNaN(ms)) iso = new Date(ms).toISOString();
  } else if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    iso = new Date(value).toISOString();
  }
  if (iso === null) return;
  if (meta.startedAt === null || iso < meta.startedAt) meta.startedAt = iso;
  if (meta.endedAt === null || iso > meta.endedAt) meta.endedAt = iso;
}

/** Adds tokens and cost to a model of the session. */
function addUsage(
  /** @type {Meta} */ meta,
  /** @type {string} */ model,
  /** @type {number} */ input,
  /** @type {number} */ output,
  /** @type {number} */ cache,
  /** @type {number | null} */ cost,
) {
  const usage = (meta.models[model] ??= { input: 0, output: 0, cache: 0, cost: null });
  usage.input += input;
  usage.output += output;
  usage.cache += cache;
  if (cost !== null) usage.cost = (usage.cost ?? 0) + cost;
}

/** Records a call of a fctry tool and, when its arguments name a task, the task. */
function noteTool(
  /** @type {Meta} */ meta,
  /** @type {string} */ tool,
  /** @type {unknown} */ args,
) {
  if (!meta.fctryTools.includes(tool)) meta.fctryTools.push(tool);
  let input = args;
  if (typeof input === "string" && input.length <= MAX_ARGUMENTS) {
    try {
      input = JSON.parse(input);
    } catch {
      input = null;
    }
  }
  if (input !== null && typeof input === "object") {
    const id = /** @type {{ id?: unknown }} */ (input).id;
    if (typeof id === "string" && TASK_ID.test(id)) meta.taskHint = id;
  }
}

/**
 * How one harness's JSONL records become metadata.
 * @typedef {object} LineFormat
 * @property {(line: Buffer) => boolean} wants  whether a line can hold anything kept
 * @property {(meta: Meta, record: any) => void} take
 * @property {(file: string) => { id?: string, parentId?: string }} [fromPath]
 */

/** @type {LineFormat} */
const claude = {
  wants: () => true,
  take(meta, record) {
    if (meta.id === null) meta.id = str(record.sessionId);
    if (meta.cwd === null) meta.cwd = str(record.cwd);
    const branch = str(record.gitBranch);
    if (branch !== null && branch !== "HEAD") meta.branch = branch;
    stamp(meta, record.timestamp);
    if (
      record.type === "assistant" &&
      record.message !== null &&
      typeof record.message === "object"
    ) {
      const message = record.message;
      const model = str(message.model);
      const usage = message.usage;
      const id = str(message.id);
      // One record per content block, all with the message's usage: count each message once.
      if (model !== null && model !== "<synthetic>" && usage && typeof usage === "object" && id) {
        if (meta.pending !== null && meta.pending.id !== id) flushPending(meta);
        meta.pending = {
          id,
          model,
          input: num(usage.input_tokens),
          output: num(usage.output_tokens),
          cache: num(usage.cache_read_input_tokens) + num(usage.cache_creation_input_tokens),
        };
      }
      if (Array.isArray(message.content)) {
        for (const part of message.content) {
          if (part?.type !== "tool_use") continue;
          const tool = fctryTool(part.name);
          if (tool !== null) noteTool(meta, tool, part.input);
        }
      }
    } else if (record.type === "cost-state") {
      if (typeof record.totalCostUSD === "number") meta.cost = record.totalCostUSD;
      const perModel = record.modelUsage;
      if (perModel && typeof perModel === "object") {
        for (const [model, usage] of Object.entries(perModel)) {
          if (typeof usage?.costUSD !== "number") continue;
          (meta.models[model] ??= { input: 0, output: 0, cache: 0, cost: null }).cost =
            usage.costUSD;
        }
      }
    }
  },
  // A subagent's log lies in `<session>/subagents/<agent>.jsonl` and carries the parent's id.
  fromPath(file) {
    const dir = dirname(file);
    if (basename(dir) !== "subagents") return {};
    const parentId = basename(dirname(dir));
    return { id: `${parentId}/${basename(file, ".jsonl")}`, parentId };
  },
};

/** Counts the message whose usage was held back to see whether another block of it follows. */
function flushPending(/** @type {Meta} */ meta) {
  const held = meta.pending;
  if (held === null) return;
  meta.pending = null;
  addUsage(meta, held.model, held.input, held.output, held.cache, null);
}

const OMP_MARKERS = ['"type":"session"', '"role":"assistant"', '"type":"model_usage"'].map((text) =>
  Buffer.from(text),
);

/** @type {LineFormat} */
const omp = {
  wants: (line) => OMP_MARKERS.some((marker) => line.includes(marker)),
  take(meta, record) {
    if (record.type === "session") {
      if (meta.id === null) meta.id = str(record.id);
      if (meta.cwd === null) meta.cwd = str(record.cwd);
      const parent = str(record.parentSession);
      // `parentSession` is the parent's log, `<time>_<id>.jsonl`.
      if (parent !== null && meta.parentId === null) {
        const name = basename(parent, ".jsonl");
        meta.parentId = name.slice(name.indexOf("_") + 1) || null;
      }
      stamp(meta, record.timestamp);
      return;
    }
    if (meta.id === null) return;
    if (record.type === "model_usage") {
      const model = str(record.model);
      if (model !== null) ompUsage(meta, model, record.usage);
      stamp(meta, record.timestamp);
      return;
    }
    const message = record.message;
    if (record.type !== "message" || message?.role !== "assistant") return;
    stamp(meta, record.timestamp);
    const model = str(message.model);
    if (model !== null) ompUsage(meta, model, message.usage);
    if (!Array.isArray(message.content)) return;
    for (const part of message.content) {
      if (part?.type !== "toolCall") continue;
      const tool = fctryTool(part.name);
      if (tool !== null) {
        noteTool(meta, tool, part.arguments);
        continue;
      }
      // omp may run an MCP tool as a command: `mcp__fctry_task_start '{...}'`.
      const command = part.arguments?.command;
      if (typeof command === "string") {
        const first = fctryTool(command.trimStart().split(/\s/, 1)[0]);
        if (first !== null && command.trimStart().startsWith("mcp__")) noteTool(meta, first, null);
      }
    }
  },
};

function ompUsage(/** @type {Meta} */ meta, /** @type {string} */ model, /** @type {any} */ usage) {
  if (!usage || typeof usage !== "object") return;
  const cost = typeof usage.cost?.total === "number" ? usage.cost.total : null;
  addUsage(
    meta,
    model,
    num(usage.input),
    num(usage.output),
    num(usage.cacheRead) + num(usage.cacheWrite),
    cost,
  );
}

const CODEX_MARKERS = [
  '"session_meta"',
  '"turn_context"',
  '"token_usage_record"',
  '"token_count"',
  '"function_call"',
].map((text) => Buffer.from(text));

/** Codex counts cached input inside `input_tokens`. */
function codexTokens(/** @type {any} */ usage) {
  const cached = num(usage.cached_input_tokens);
  return {
    input: Math.max(0, num(usage.input_tokens) - cached),
    output: num(usage.output_tokens),
    cache: cached + num(usage.cache_write_input_tokens),
    cost: null,
  };
}

/** @type {LineFormat} */
const codex = {
  wants: (line) => CODEX_MARKERS.some((marker) => line.includes(marker)),
  take(meta, record) {
    const payload = record.payload;
    if (payload === null || typeof payload !== "object") return;
    stamp(meta, record.timestamp);
    if (record.type === "session_meta") {
      // A forked or subagent log repeats its parent's meta after its own: the first one counts.
      if (meta.id !== null) return;
      meta.id = str(payload.id);
      meta.cwd = str(payload.cwd);
      meta.branch = str(payload.git?.branch);
      meta.parentId = str(payload.parent_thread_id);
      stamp(meta, payload.timestamp);
    } else if (record.type === "turn_context") {
      const model = str(payload.model);
      if (model === null) return;
      meta.model = model;
      const turn = str(payload.turn_id);
      if (turn !== null) meta.turns[turn] = model;
    } else if (record.type === "token_usage_record") {
      if (!payload.usage || typeof payload.usage !== "object") return;
      meta.perTurn = true;
      const model = meta.turns[str(payload.turn_id) ?? ""] ?? meta.model ?? "unknown";
      const usage = codexTokens(payload.usage);
      addUsage(meta, model, usage.input, usage.output, usage.cache, null);
    } else if (payload.type === "token_count") {
      const total = payload.info?.total_token_usage;
      if (total && typeof total === "object") meta.totals = codexTokens(total);
    } else if (payload.type === "function_call") {
      const namespace = str(payload.namespace);
      const tool =
        namespace !== null && FCTRY_NAMESPACE.test(namespace)
          ? str(payload.name)
          : fctryTool(payload.name);
      if (tool !== null) noteTool(meta, tool, payload.arguments);
    }
  },
};

/** The line formats by harness. */
export const LINE_FORMATS = /** @type {Record<"claude" | "codex" | "omp", LineFormat>} */ ({
  claude,
  codex,
  omp,
});

/** The session a log's metadata describes, or null when it is not one (yet). */
export function sessionOf(/** @type {Meta} */ meta) {
  if (meta.id === null || meta.startedAt === null || meta.endedAt === null) return null;
  /** @type {Record<string, Usage>} */
  const models = {};
  for (const [model, usage] of Object.entries(meta.models)) models[model] = { ...usage };
  const held = meta.pending;
  if (held !== null) {
    const usage = (models[held.model] ??= { input: 0, output: 0, cache: 0, cost: null });
    usage.input += held.input;
    usage.output += held.output;
    usage.cache += held.cache;
  }
  // Codex without per-response records: the cumulative count, on the last model.
  if (!meta.perTurn && meta.totals !== null) {
    const model = meta.model ?? "unknown";
    models[model] = { ...meta.totals };
  }
  for (const model of Object.values(meta.turns)) models[model] ??= emptyUsage();
  if (meta.model !== null) models[meta.model] ??= emptyUsage();
  return /** @type {Session} */ ({
    id: meta.id,
    parentId: meta.parentId,
    cwd: meta.cwd,
    branch: meta.branch,
    startedAt: meta.startedAt,
    endedAt: meta.endedAt,
    models,
    cost: meta.cost,
    fctryTools: [...meta.fctryTools].sort(),
    taskHint: meta.taskHint,
  });
}

/** @returns {Usage} */
const emptyUsage = () => ({ input: 0, output: 0, cache: 0, cost: null });

/**
 * Reads the complete lines of a log from `start`, at most about `capBytes`, and hands each wanted
 * one to `take` as a parsed record. Answers where the next read starts (the first byte after the
 * last newline) and whether it stopped at the cap.
 * @param {string} file
 * @param {{ start: number, capBytes: number, zstd: boolean, signal?: AbortSignal | undefined }} options
 * @param {LineFormat} format
 * @param {Meta} meta
 */
export async function readLines(file, { start, capBytes, zstd, signal }, format, meta) {
  const raw = createReadStream(file, zstd ? {} : { start });
  const stream = zstd ? raw.pipe(createZstdDecompress()) : raw;
  /** @type {Buffer[]} */
  let pending = [];
  let pendingBytes = 0;
  let skipping = false;
  let offset = zstd ? 0 : start;
  let read = 0;
  let capped = false;
  /** @param {Buffer} line */
  const handle = (line) => {
    if (line.length === 0 || !format.wants(line)) return;
    let record;
    try {
      record = JSON.parse(line.toString("utf8"));
    } catch {
      return;
    }
    if (record !== null && typeof record === "object" && !Array.isArray(record)) {
      format.take(meta, record);
    }
  };
  try {
    for await (const chunk of stream) {
      const bytes = /** @type {Buffer} */ (chunk);
      read += bytes.length;
      let from = 0;
      for (;;) {
        const newline = bytes.indexOf(10, from);
        if (newline === -1) break;
        const tail = bytes.subarray(from, newline);
        offset += pendingBytes + tail.length + 1;
        if (!skipping) handle(pendingBytes === 0 ? tail : Buffer.concat([...pending, tail]));
        pending = [];
        pendingBytes = 0;
        skipping = false;
        from = newline + 1;
      }
      if (from < bytes.length) {
        const rest = bytes.subarray(from);
        pendingBytes += rest.length;
        if (!skipping) pending.push(rest);
        if (pendingBytes > MAX_LINE_BYTES && !skipping) {
          skipping = true;
          pending = [];
        }
      }
      if (read >= capBytes || signal?.aborted === true) {
        capped = true;
        break;
      }
    }
  } finally {
    raw.destroy();
    if (stream !== raw) stream.destroy();
  }
  return { offset, capped };
}

/**
 * The log files below a directory: `.jsonl`, and `.jsonl.zst` when `zstd`; dot names are left
 * out. A missing directory has none.
 * @param {string} root
 * @param {boolean} zstd
 * @returns {Promise<string[]>}
 */
export async function discover(root, zstd) {
  /** @type {string[]} */
  const found = [];
  /** @param {string} dir @param {number} depth */
  const walk = async (dir, depth) => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < MAX_DEPTH) await walk(path, depth + 1);
      } else if (
        entry.isFile() &&
        (entry.name.endsWith(".jsonl") || (zstd && entry.name.endsWith(".jsonl.zst")))
      ) {
        found.push(path);
      }
    }
  };
  await walk(root, 0);
  return found.sort();
}

/**
 * The OpenCode sessions in a database updated after `since` (epoch ms), read-only. Tokens and
 * cost come from the assistant messages, fctry tools from the tool parts; no text is selected.
 * @param {string} file
 * @param {number} since
 * @returns {{ sessions: Session[], updatedUntil: number }}
 */
export function readOpencode(file, since) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows =
      /** @type {{ id: string, parent_id: string | null, directory: string, time_created: number, time_updated: number }[]} */ (
        db
          .prepare(
            `SELECT id, parent_id, directory, time_created, time_updated FROM session
           WHERE time_updated > ? ORDER BY time_updated`,
          )
          .all(since)
      );
    if (rows.length === 0) return { sessions: [], updatedUntil: since };
    const ids = JSON.stringify(rows.map((row) => row.id));
    /** @type {Map<string, Session>} */
    const byId = new Map();
    for (const row of rows) {
      byId.set(row.id, {
        id: row.id,
        parentId: row.parent_id,
        cwd: row.directory,
        branch: null,
        startedAt: new Date(row.time_created).toISOString(),
        endedAt: new Date(row.time_updated).toISOString(),
        models: {},
        cost: null,
        fctryTools: [],
        taskHint: null,
      });
    }
    const usage =
      /** @type {{ session_id: string, model: string | null, input: number | null, output: number | null, cache: number | null, cost: number | null }[]} */ (
        db
          .prepare(
            `SELECT session_id, json_extract(data, '$.modelID') AS model,
             sum(json_extract(data, '$.tokens.input')) AS input,
             sum(json_extract(data, '$.tokens.output')) AS output,
             sum(coalesce(json_extract(data, '$.tokens.cache.read'), 0)
               + coalesce(json_extract(data, '$.tokens.cache.write'), 0)) AS cache,
             sum(json_extract(data, '$.cost')) AS cost
           FROM message
           WHERE session_id IN (SELECT value FROM json_each(?))
             AND json_extract(data, '$.role') = 'assistant'
           GROUP BY session_id, model`,
          )
          .all(ids)
      );
    for (const row of usage) {
      const session = byId.get(row.session_id);
      if (session === undefined || row.model === null) continue;
      session.models[row.model] = {
        input: num(row.input),
        output: num(row.output),
        cache: num(row.cache),
        cost: typeof row.cost === "number" ? row.cost : null,
      };
    }
    const tools = /** @type {{ session_id: string, tool: string, id: unknown }[]} */ (
      db
        .prepare(
          `SELECT session_id, json_extract(data, '$.tool') AS tool,
             json_extract(data, '$.state.input.id') AS id
           FROM part
           WHERE session_id IN (SELECT value FROM json_each(?))
             AND json_extract(data, '$.type') = 'tool'
             AND json_extract(data, '$.tool') LIKE 'fctry%'`,
        )
        .all(ids)
    );
    for (const row of tools) {
      const session = byId.get(row.session_id);
      const tool = fctryTool(row.tool);
      if (session === undefined || tool === null) continue;
      if (!session.fctryTools.includes(tool)) session.fctryTools.push(tool);
      if (typeof row.id === "string" && TASK_ID.test(row.id)) session.taskHint = row.id;
    }
    for (const session of byId.values()) {
      const costs = Object.values(session.models).map((model) => model.cost);
      session.cost = costs.some((cost) => cost !== null)
        ? costs.reduce((sum, cost) => (sum ?? 0) + (cost ?? 0), 0)
        : null;
      session.fctryTools.sort();
    }
    return { sessions: [...byId.values()], updatedUntil: rows.at(-1)?.time_updated ?? since };
  } finally {
    db.close();
  }
}
