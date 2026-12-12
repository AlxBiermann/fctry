import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdCompressSync } from "node:zlib";
import type { PluginSummary, PluginValidation, Task } from "@fctry/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { improveModule } from "../improve/index.ts";
import { tasksModule } from "../tasks/index.ts";
import { CORE_PLUGIN_DIR, SPEC, fixture } from "../tasks/test-helpers.ts";
import type { Fixture } from "../tasks/test-helpers.ts";
import { pluginsModule } from "./index.ts";

const SESSIONS_DIR = join(dirname(CORE_PLUGIN_DIR), "sessions");
/** A prompt no stored field may contain. */
const SECRET = "Prompt text: deploy the gizmo with the zebra password";
const MINUTE = 60_000;
const DAY = 86_400_000;

interface Totals {
  sessions: number;
  ms: number;
  tokens: number;
  cacheTokens: number;
  cost: number | null;
  costSessions: number;
}
interface Split {
  factory: Totals;
  direct: Totals;
  share: number | null;
}
interface Stats {
  total: Split;
  outside: number;
  harnesses: (Split & { harness: string; models: (Split & { model: string })[] })[];
  outcomes: {
    harness: string;
    tasks: number;
    merged: number;
    done: number;
    neededHuman: number;
    reviewRounds: number | null;
  }[];
  daily: { date: string; factory: number; direct: number; share: number | null }[];
}
interface Listed {
  harness: string;
  id: string;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  model: string | null;
  models: string[];
  projectId: string;
  cwd: string | null;
  branch: string | null;
  factory: boolean;
  rule: string | null;
  taskId: string | null;
  fctryTools: string[];
  tokens: number;
  cacheTokens: number;
  cost: number | null;
}
interface List {
  total: number;
  sessions: Listed[];
}
interface Status {
  lastScan: { harnesses: { harness: string; files: number; read: number; sessions: number }[] };
}

let f: Fixture;
let user: string;
let savedHome: string | undefined;

beforeEach(async () => {
  f = await fixture([tasksModule, improveModule, pluginsModule]);
  await f.call("project.add", { path: f.repo });
  // The readers look below the user's home; point it at an empty one.
  user = join(f.root, "user");
  mkdirSync(user);
  savedHome = process.env.HOME;
  process.env.HOME = user;
});

afterEach(async () => {
  process.env.HOME = savedHome;
  await f.cleanup();
});

const iso = (ms: number) => new Date(ms).toISOString();
const jsonl = (records: unknown[]) =>
  records.map((record) => `${JSON.stringify(record)}\n`).join("");
function put(file: string, text: string | Buffer) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

const approve = async (values: Record<string, unknown> = {}) => {
  await f.call<PluginSummary>("plugin.approve", { id: "sessions" }, "ui");
  await f.call(
    "plugin.configure",
    { id: "sessions", values: { intervalMinutes: 0, ...values } },
    "ui",
  );
};
const scan = () => f.call<Status>("sessions.scan", {}, "ui");
const list = (input: Record<string, unknown> = {}) => f.call<List>("sessions.list", input, "ui");
const stats = (input: Record<string, unknown> = {}) =>
  f.call<Stats>("sessions.stats", input, "agent");
const scanned = (status: Status, harness: string) =>
  status.lastScan.harnesses.find((row) => row.harness === harness);

interface ClaudeOptions {
  id: string;
  cwd: string;
  start: number;
  end: number;
  model?: string;
  tool?: { name: string; input: unknown };
  branch?: string;
}

/** A Claude Code log: a user prompt, one message split into two records, a reply, unknown and cost records. */
function claudeLog(options: ClaudeOptions) {
  const { id, cwd, start, end } = options;
  const model = options.model ?? "claude-opus-5-5";
  const base = { sessionId: id, cwd, gitBranch: options.branch ?? "main", version: "9.9.9" };
  const usage = {
    input_tokens: 100,
    output_tokens: 50,
    cache_read_input_tokens: 1000,
    cache_creation_input_tokens: 10,
  };
  return jsonl([
    {
      type: "queue-operation",
      operation: "enqueue",
      timestamp: iso(start),
      sessionId: id,
      content: SECRET,
    },
    { ...base, type: "user", timestamp: iso(start), message: { role: "user", content: SECRET } },
    {
      ...base,
      type: "assistant",
      timestamp: iso(start + 1000),
      message: { id: "m1", model, usage, content: [{ type: "thinking", thinking: SECRET }] },
    },
    {
      ...base,
      type: "assistant",
      timestamp: iso(start + 1000),
      message: {
        id: "m1",
        model,
        usage,
        content: [
          options.tool === undefined
            ? { type: "tool_use", name: "Bash", input: { command: SECRET } }
            : { type: "tool_use", ...options.tool },
        ],
      },
    },
    {
      ...base,
      type: "assistant",
      timestamp: iso(end),
      message: {
        id: "m2",
        model,
        usage: { input_tokens: 10, output_tokens: 5 },
        content: [{ type: "text", text: SECRET }],
      },
    },
    { type: "brand-new-record", sessionId: id, whatever: { nested: [1, 2] } },
    { type: "last-prompt", lastPrompt: SECRET, sessionId: id },
    {
      type: "cost-state",
      sessionId: id,
      totalCostUSD: 0.5,
      modelUsage: { [model]: { costUSD: 0.5 } },
    },
  ]);
}

const claudeFile = (name: string, id: string) =>
  join(user, ".claude", "projects", name, `${id}.jsonl`);

describe("the sessions plugin", () => {
  it("ships beside the core plugin, valid and waiting for approval", async () => {
    const listed = await f.call<PluginSummary[]>("plugin.list", {});
    expect(listed.find((plugin) => plugin.id === "sessions")).toMatchObject({
      scope: "global",
      state: "needs_approval",
    });
    expect(await f.call<PluginValidation>("plugin.validate", { path: SESSIONS_DIR })).toEqual({
      ok: true,
      problems: [],
    });
  });

  it("reads a Claude Code log once per message, skips unknown records and waits for a cut-off line", async () => {
    const now = Date.now();
    const file = put(
      claudeFile("-demo", "c-1"),
      claudeLog({
        id: "c-1",
        cwd: f.repo,
        start: now - 10 * MINUTE,
        end: now - 5 * MINUTE,
        branch: "feature/x",
      }),
    );
    // A record still being written: no newline yet.
    appendFileSync(file, '{"type":"assistant","sessionId":"c-1","timestamp":"');
    await approve();
    const first = await scan();
    expect(scanned(first, "claude")).toMatchObject({ files: 1, read: 1, sessions: 1 });

    const [session] = (await list()).sessions;
    expect(session).toMatchObject({
      harness: "claude",
      id: "c-1",
      model: "claude-opus-5-5",
      branch: "feature/x",
      factory: false,
      // m1 counted once although its usage is on two records.
      tokens: 165,
      cacheTokens: 1010,
      cost: 0.5,
      startedAt: iso(now - 10 * MINUTE),
      endedAt: iso(now - 5 * MINUTE),
      durationMs: 5 * MINUTE,
    });

    // The rest of the line arrives, and a second log appears: only the changed logs are read.
    const later = now - MINUTE;
    appendFileSync(
      file,
      `${iso(later).slice(0)}","message":{"id":"m3","model":"claude-opus-5-5","usage":{"input_tokens":1,"output_tokens":1}}}\n`,
    );
    put(
      claudeFile("-elsewhere", "c-2"),
      claudeLog({
        id: "c-2",
        cwd: "/somewhere/else",
        start: now - 3 * MINUTE,
        end: now - 2 * MINUTE,
      }),
    );
    put(join(user, ".claude", "projects", "-demo", "memory", "notes.md"), SECRET);
    const second = await scan();
    expect(scanned(second, "claude")).toMatchObject({ files: 2, read: 2, sessions: 2 });
    expect((await list()).sessions).toMatchObject([
      { id: "c-1", tokens: 167, endedAt: iso(later) },
    ]);

    const third = await scan();
    expect(scanned(third, "claude")).toMatchObject({ files: 2, read: 0, sessions: 2 });
  });

  it("reads a compressed Codex log with its turn models and fctry tool calls", async () => {
    const now = Date.now();
    const task = await f.call<Task>("task.create", {
      project: "demo",
      kind: "build",
      title: "Codex",
      spec: SPEC,
    });
    const at = (offset: number) => iso(now - 20 * MINUTE + offset * MINUTE);
    const records = [
      {
        timestamp: at(0),
        type: "session_meta",
        payload: {
          id: "x-1",
          timestamp: at(0),
          cwd: join(f.repo, "packages"),
          git: { branch: "codex/work" },
          base_instructions: SECRET,
        },
      },
      {
        timestamp: at(1),
        type: "turn_context",
        payload: { turn_id: "t1", model: "gpt-x", cwd: f.repo },
      },
      {
        timestamp: at(1),
        type: "response_item",
        payload: { type: "message", role: "user", content: [{ type: "input_text", text: SECRET }] },
      },
      {
        timestamp: at(2),
        type: "response_item",
        payload: {
          type: "function_call",
          namespace: "mcp__fctry",
          name: "task_start",
          arguments: JSON.stringify({ id: task.id, note: SECRET }),
        },
      },
      {
        timestamp: at(3),
        type: "token_usage_record",
        payload: {
          turn_id: "t1",
          usage: {
            input_tokens: 300,
            cached_input_tokens: 200,
            output_tokens: 40,
            cache_write_input_tokens: 0,
          },
        },
      },
      {
        timestamp: at(4),
        type: "turn_context",
        payload: { turn_id: "t2", model: "gpt-y", cwd: f.repo },
      },
      {
        timestamp: at(5),
        type: "token_usage_record",
        payload: {
          turn_id: "t2",
          usage: { input_tokens: 50, cached_input_tokens: 0, output_tokens: 5 },
        },
      },
      {
        timestamp: at(6),
        type: "event_msg",
        payload: {
          type: "token_count",
          info: { total_token_usage: { input_tokens: 350, output_tokens: 45 } },
        },
      },
      { timestamp: at(7), type: "event_msg", payload: { type: "some_future_event", text: SECRET } },
    ];
    put(
      join(user, ".codex", "sessions", "2026", "12", "10", "rollout-x-1.jsonl.zst"),
      zstdCompressSync(Buffer.from(jsonl(records))),
    );
    await approve();
    await scan();
    expect((await list()).sessions).toMatchObject([
      {
        harness: "codex",
        id: "x-1",
        branch: "codex/work",
        models: ["gpt-x", "gpt-y"],
        tokens: 140 + 55,
        cacheTokens: 200,
        cost: null,
        factory: true,
        rule: "mcp",
        taskId: task.id,
        fctryTools: ["task_start"],
        // The last record a reader keeps; the unknown event after it is not read.
        durationMs: 6 * MINUTE,
      },
    ]);
    const harness = (await stats()).harnesses[0];
    expect(harness?.models.map((row) => [row.model, row.factory.tokens, row.factory.cost])).toEqual(
      [
        ["gpt-x", 140, null],
        ["gpt-y", 55, null],
      ],
    );
  });

  it("reads omp logs and counts a subagent's log into its parent session", async () => {
    const now = Date.now();
    const dir = join(user, ".omp", "agent", "sessions", "-demo");
    const stem = "2026-12-10T10-00-00-000Z_o-1";
    const parent = put(
      join(dir, `${stem}.jsonl`),
      jsonl([
        { type: "title", v: 1, title: SECRET },
        { type: "session", id: "o-1", cwd: f.repo, timestamp: iso(now - 30 * MINUTE), version: 3 },
        {
          type: "model_change",
          id: "a",
          model: "anthropic/claude-opus",
          timestamp: iso(now - 30 * MINUTE),
        },
        {
          type: "message",
          id: "b",
          timestamp: iso(now - 29 * MINUTE),
          message: { role: "user", content: [{ type: "text", text: SECRET }] },
        },
        {
          type: "message",
          id: "c",
          timestamp: iso(now - 20 * MINUTE),
          message: {
            role: "assistant",
            model: "claude-opus",
            usage: { input: 10, output: 20, cacheRead: 100, cacheWrite: 0, cost: { total: 0.25 } },
            content: [
              { type: "thinking", thinking: SECRET },
              {
                type: "toolCall",
                name: "bash",
                arguments: { command: `mcp__fctry_task_list '{"note":"${SECRET}"}'` },
              },
            ],
          },
        },
        { type: "custom", customType: "unknown-to-us", data: { text: SECRET } },
      ]),
    );
    put(
      join(dir, stem, "Worker.jsonl"),
      jsonl([
        { type: "title", v: 1, title: SECRET },
        {
          type: "session",
          id: "o-1-w",
          cwd: f.repo,
          parentSession: parent,
          timestamp: iso(now - 25 * MINUTE),
        },
        {
          type: "message",
          timestamp: iso(now - 15 * MINUTE),
          message: {
            role: "assistant",
            model: "claude-haiku",
            usage: { input: 5, output: 5, cacheRead: 0, cacheWrite: 0, cost: { total: 0.05 } },
            content: [],
          },
        },
      ]),
    );
    // A log without a session record (an edit journal) is not a session.
    put(join(dir, stem, "changes.jsonl"), jsonl([{ type: "change", path: SECRET }]));
    await approve();
    const status = await scan();
    expect(scanned(status, "omp")).toMatchObject({ files: 3, sessions: 1 });
    const { sessions } = await list();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      harness: "omp",
      id: "o-1",
      models: ["claude-opus", "claude-haiku"],
      tokens: 40,
      cacheTokens: 100,
      cost: 0.3,
      factory: true,
      rule: "mcp",
      fctryTools: ["task_list"],
      durationMs: 15 * MINUTE,
    });
  });

  it("reads OpenCode's database without its text", async () => {
    const now = Date.now();
    const file = join(user, ".local", "share", "opencode", "opencode.db");
    mkdirSync(dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    db.exec(`
      CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, parent_id TEXT, slug TEXT NOT NULL,
        directory TEXT NOT NULL, title TEXT NOT NULL, version TEXT NOT NULL, time_created INTEGER NOT NULL,
        time_updated INTEGER NOT NULL, cost REAL DEFAULT 0 NOT NULL);
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL,
        time_updated INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL,
        time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
    `);
    const session = db.prepare("INSERT INTO session VALUES (?, 'p', ?, 's', ?, ?, '1', ?, ?, 0)");
    session.run("oc-1", null, f.repo, SECRET, now - 40 * MINUTE, now - 30 * MINUTE);
    session.run("oc-1-sub", "oc-1", f.repo, SECRET, now - 35 * MINUTE, now - 32 * MINUTE);
    const message = db.prepare("INSERT INTO message VALUES (?, ?, 0, 0, ?)");
    message.run("m1", "oc-1", JSON.stringify({ role: "user", text: SECRET }));
    const assistant = (model: string, input: number, cost: number) =>
      JSON.stringify({
        role: "assistant",
        modelID: model,
        cost,
        tokens: { input, output: 3, reasoning: 0, cache: { read: 1, write: 1 } },
      });
    message.run("m2", "oc-1", assistant("kimi", 7, 0.1));
    message.run("m3", "oc-1-sub", assistant("kimi", 2, 0.05));
    const part = db.prepare("INSERT INTO part VALUES (?, 'm2', ?, 0, 0, ?)");
    part.run("p1", "oc-1", JSON.stringify({ type: "text", text: SECRET }));
    part.run(
      "p2",
      "oc-1",
      JSON.stringify({
        type: "tool",
        tool: "fctry_task_get",
        state: { input: { id: "B-99", text: SECRET } },
      }),
    );
    db.close();
    await approve();
    await scan();
    expect((await list()).sessions).toMatchObject([
      {
        harness: "opencode",
        id: "oc-1",
        models: ["kimi"],
        tokens: 7 + 3 + 2 + 3,
        cacheTokens: 4,
        cost: 0.15000000000000002,
        factory: true,
        rule: "mcp",
        // B-99 is not a task fctry knows.
        taskId: null,
        durationMs: 10 * MINUTE,
      },
    ]);
    // Nothing changed: the database is not read again.
    expect(scanned(await scan(), "opencode")).toMatchObject({ files: 1, read: 0 });
  });

  it("attributes by worktree, by overlap with a fctry session and by MCP calls, else direct, and counts sessions outside projects", async () => {
    const now = Date.now();
    const created = await f.call<Task>("task.create", {
      project: "demo",
      kind: "build",
      title: "Overlap",
      spec: SPEC,
    });
    await f.call(
      "task.start",
      { id: created.id, agent: { label: "claude", harness: "claude" }, cwd: f.repo },
      "agent",
    );
    const worktree = join(`${f.repo}-worktrees`, "B-77", "src");
    put(
      claudeFile("-wt", "wt"),
      claudeLog({ id: "wt", cwd: worktree, start: now - 3 * DAY, end: now - 3 * DAY + MINUTE }),
    );
    put(
      claudeFile("-ov", "ov"),
      claudeLog({ id: "ov", cwd: f.repo, start: now - MINUTE, end: now + MINUTE }),
    );
    put(
      claudeFile("-mcp", "mcp"),
      claudeLog({
        id: "mcp",
        cwd: f.repo,
        start: now - 2 * DAY,
        end: now - 2 * DAY + MINUTE,
        tool: { name: "mcp__plugin_fctry_fctry__task_get", input: { id: created.id } },
      }),
    );
    put(
      claudeFile("-direct", "direct"),
      claudeLog({
        id: "direct",
        cwd: join(f.repo, "docs"),
        start: now - DAY,
        end: now - DAY + 2 * MINUTE,
      }),
    );
    put(
      claudeFile("-out", "out"),
      claudeLog({ id: "out", cwd: "/elsewhere/repo", start: now - DAY, end: now - DAY + MINUTE }),
    );
    await approve();
    await scan();
    const { sessions, total } = await list();
    expect(total).toBe(4);
    expect(
      Object.fromEntries(sessions.map((s) => [s.id, [s.factory, s.rule, s.taskId, s.projectId]])),
    ).toEqual({
      wt: [true, "worktree", null, "demo"],
      ov: [true, "overlap", created.id, "demo"],
      mcp: [true, "mcp", created.id, "demo"],
      direct: [false, null, null, "demo"],
    });
    expect((await list({ factory: false })).sessions.map((s) => s.id)).toEqual(["direct"]);
    expect((await stats()).outside).toBe(1);
  });

  it("removes sessions older than the days to keep and does not read older logs", async () => {
    const now = Date.now();
    put(
      claudeFile("-a", "new"),
      claudeLog({ id: "new", cwd: f.repo, start: now - 2 * MINUTE, end: now - MINUTE }),
    );
    put(
      claudeFile("-a", "ended"),
      claudeLog({ id: "ended", cwd: f.repo, start: now - 4 * DAY, end: now - 3 * DAY }),
    );
    const old = put(
      claudeFile("-a", "old"),
      claudeLog({ id: "old", cwd: f.repo, start: now - 6 * DAY, end: now - 5 * DAY }),
    );
    utimesSync(old, new Date(now - 5 * DAY), new Date(now - 5 * DAY));
    await approve();
    expect(scanned(await scan(), "claude")).toMatchObject({ files: 3, sessions: 3 });
    expect((await list({ days: 30 })).sessions.map((s) => s.id)).toEqual(["new", "ended", "old"]);

    // The log of `ended` changed recently, so it is still read; its session ended too long ago.
    await f.call("plugin.configure", { id: "sessions", values: { keepDays: 2 } }, "ui");
    expect(scanned(await scan(), "claude")).toMatchObject({ files: 2, sessions: 1 });
    expect((await list({ days: 30 })).sessions.map((s) => s.id)).toEqual(["new"]);

    // A new log older than the days to keep is not read at all.
    const older = put(
      claudeFile("-a", "older"),
      claudeLog({ id: "older", cwd: f.repo, start: now - 6 * DAY, end: now - 5 * DAY }),
    );
    utimesSync(older, new Date(now - 5 * DAY), new Date(now - 5 * DAY));
    expect(scanned(await scan(), "claude")).toMatchObject({ files: 2, read: 0, sessions: 1 });
  });

  it("drops the kept metadata of expired sessions and reads a log that grows again from its start", async () => {
    const now = Date.now();
    const ended = put(
      claudeFile("-a", "ended"),
      claudeLog({ id: "ended", cwd: f.repo, start: now - 4 * DAY, end: now - 3 * DAY }),
    );
    const old = put(
      claudeFile("-a", "old"),
      claudeLog({ id: "old", cwd: f.repo, start: now - 6 * DAY, end: now - 5 * DAY }),
    );
    utimesSync(old, new Date(now - 5 * DAY), new Date(now - 5 * DAY));
    await approve();
    await scan();
    const index = new DatabaseSync(join(f.home, "sessions", "index.db"));
    const state = (path: string) =>
      index.prepare("SELECT state FROM files WHERE path = ?").get(path) as
        { state: string | null } | undefined;
    try {
      const kept = state(ended)?.state;
      expect(kept).toContain('"id":"ended"');
      expect(state(old)?.state).toContain('"id":"old"');

      await f.call("plugin.configure", { id: "sessions", values: { keepDays: 2 } }, "ui");
      await scan();
      expect((await list({ days: 30 })).total).toBe(0);
      // The log no scan reads any more is forgotten; the expired session's metadata is gone.
      expect(state(old)).toBeUndefined();
      expect(state(ended)).toEqual({ state: null });

      // Metadata an earlier version left behind goes with the next scan.
      index.prepare("UPDATE files SET state = ? WHERE path = ?").run(kept ?? null, ended);
      await scan();
      expect(state(ended)).toEqual({ state: null });
    } finally {
      index.close();
    }

    // The log grows: it is read from the start, so the session is whole again.
    appendFileSync(
      ended,
      `${JSON.stringify({
        type: "assistant",
        sessionId: "ended",
        timestamp: iso(now - MINUTE),
        message: {
          id: "m9",
          model: "claude-opus-5-5",
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      })}\n`,
    );
    expect(scanned(await scan(), "claude")).toMatchObject({ read: 1, sessions: 1 });
    expect((await list({ days: 30 })).sessions).toMatchObject([
      {
        id: "ended",
        startedAt: iso(now - 4 * DAY),
        endedAt: iso(now - MINUTE),
        tokens: 167,
        cost: 0.5,
      },
    ]);
  });

  it("attributes a session again when fctry's side changes and writes only changed answers", async () => {
    const now = Date.now();
    put(
      claudeFile("-late", "late"),
      claudeLog({ id: "late", cwd: join(f.repo, "docs"), start: now - MINUTE, end: now + MINUTE }),
    );
    put(
      claudeFile("-wt", "wt"),
      claudeLog({
        id: "wt",
        cwd: join(`${f.repo}-worktrees`, "B-77"),
        start: now - DAY,
        end: now - DAY + MINUTE,
      }),
    );
    await approve();
    await scan();
    const answers = async () =>
      Object.fromEntries(
        (await list()).sessions.map((s) => [s.id, [s.factory, s.rule, s.taskId, s.projectId]]),
      );
    expect(await answers()).toEqual({
      late: [false, null, null, "demo"],
      wt: [true, "worktree", null, "demo"],
    });

    const index = new DatabaseSync(join(f.home, "sessions", "index.db"));
    try {
      index.exec(`CREATE TABLE attributed (key TEXT NOT NULL);
        CREATE TRIGGER attributed AFTER UPDATE OF root_key, project_id, factory, rule, task_id
        ON sessions BEGIN INSERT INTO attributed (key) VALUES (new.key); END;`);
      const written = () =>
        (index.prepare("SELECT key FROM attributed").all() as { key: string }[]).map(
          (row) => row.key,
        );

      await scan();
      expect(written()).toEqual([]);

      // A fctry session in the repository now overlaps the one in a directory below it.
      const created = await f.call<Task>("task.create", {
        project: "demo",
        kind: "build",
        title: "Late",
        spec: SPEC,
      });
      await f.call(
        "task.start",
        { id: created.id, agent: { label: "claude", harness: "claude" }, cwd: f.repo },
        "agent",
      );
      await scan();
      expect(await answers()).toEqual({
        late: [true, "overlap", created.id, "demo"],
        wt: [true, "worktree", null, "demo"],
      });
      expect(written()).toEqual([expect.stringContaining("late.jsonl")]);

      await scan();
      expect(written()).toHaveLength(1);
    } finally {
      index.close();
    }
  });

  it("reads extra log directories and leaves out a harness that is turned off", async () => {
    const now = Date.now();
    const extra = join(f.root, "more-claude");
    put(
      join(extra, "-x", "e.jsonl"),
      claudeLog({ id: "e", cwd: f.repo, start: now - 2 * MINUTE, end: now - MINUTE }),
    );
    put(
      claudeFile("-x", "d"),
      claudeLog({ id: "d", cwd: f.repo, start: now - 2 * MINUTE, end: now - MINUTE }),
    );
    await approve({ claudeDirs: extra });
    await scan();
    expect((await list()).sessions.map((s) => s.id).sort()).toEqual(["d", "e"]);
    await f.call("plugin.configure", { id: "sessions", values: { readClaude: false } }, "ui");
    expect(scanned(await scan(), "claude")).toMatchObject({ files: 0, read: 0 });
  });

  it("sums the period per harness and model, with the share through the factory per day", async () => {
    const now = Date.now();
    const tool = { name: "mcp__fctry__task_get", input: {} };
    put(
      claudeFile("-s", "f1"),
      claudeLog({ id: "f1", cwd: f.repo, start: now - 10 * MINUTE, end: now - 5 * MINUTE, tool }),
    );
    put(
      claudeFile("-s", "f2"),
      claudeLog({
        id: "f2",
        cwd: f.repo,
        start: now - DAY,
        end: now - DAY + MINUTE,
        tool,
        model: "claude-sonnet",
      }),
    );
    put(
      claudeFile("-s", "d1"),
      claudeLog({ id: "d1", cwd: f.repo, start: now - DAY, end: now - DAY + 2 * MINUTE }),
    );
    put(
      claudeFile("-s", "old"),
      claudeLog({ id: "old", cwd: f.repo, start: now - 20 * DAY, end: now - 20 * DAY + MINUTE }),
    );
    await approve();
    await scan();
    const week = await stats({ days: 7 });
    expect(week.total.factory).toMatchObject({
      sessions: 2,
      ms: 6 * MINUTE,
      tokens: 330,
      cost: 1,
      costSessions: 2,
    });
    expect(week.total.direct).toMatchObject({
      sessions: 1,
      ms: 2 * MINUTE,
      tokens: 165,
      cost: 0.5,
    });
    expect(week.total.share).toBeCloseTo(2 / 3);
    const [claude] = week.harnesses;
    expect(claude?.harness).toBe("claude");
    expect(claude?.share).toBeCloseTo(2 / 3);
    expect(
      claude?.models.map((row) => [
        row.model,
        row.factory.sessions,
        row.direct.sessions,
        row.share,
      ]),
    ).toEqual([
      ["claude-opus-5-5", 1, 1, 0.5],
      ["claude-sonnet", 1, 0, 1],
    ]);
    expect(week.daily).toHaveLength(7);
    expect(week.daily.at(-1)).toMatchObject({
      date: iso(now).slice(0, 10),
      factory: 1,
      direct: 0,
      share: 1,
    });
    expect(week.daily.at(-2)).toMatchObject({ factory: 1, direct: 1, share: 0.5 });
    expect(week.daily[0]).toMatchObject({ factory: 0, direct: 0, share: null });
    expect((await stats({ days: 30 })).total.direct.sessions).toBe(2);
    expect((await stats({ project: "nope" })).total.share).toBeNull();
  });

  it("joins what became of the factory tasks per harness", async () => {
    const now = Date.now();
    const make = async (title: string) =>
      (await f.call<Task>("task.create", { project: "demo", kind: "build", title, spec: SPEC })).id;
    const merged = await make("Merged");
    const held = await make("Held");
    const store = f.engine.store;
    store.tasks.update(merged, {
      status: "done",
      pr: { number: 1, url: "https://example.com/1", state: "merged" },
    });
    for (const [round, verdict] of [
      [1, "changes-requested"],
      [2, "approve"],
    ] as const) {
      f.engine.emit({
        projectId: "demo",
        taskId: merged,
        type: "review.submitted",
        actor: "agent",
        data: { reviewId: `r${String(round)}`, round, verdict, sessionId: "s" },
      });
    }
    f.engine.emit({
      projectId: "demo",
      taskId: held,
      type: "task.needs_human",
      actor: "system",
      data: { reason: "stuck" },
    });
    store.tasks.update(held, { status: "active" });
    const call = (id: string) => ({ name: "mcp__fctry__task_start", input: { id } });
    put(
      claudeFile("-o", "a"),
      claudeLog({
        id: "a",
        cwd: f.repo,
        start: now - 9 * MINUTE,
        end: now - 8 * MINUTE,
        tool: call(merged),
      }),
    );
    put(
      claudeFile("-o", "b"),
      claudeLog({
        id: "b",
        cwd: f.repo,
        start: now - 7 * MINUTE,
        end: now - 6 * MINUTE,
        tool: call(held),
      }),
    );
    put(
      claudeFile("-o", "c"),
      claudeLog({
        id: "c",
        cwd: f.repo,
        start: now - 5 * MINUTE,
        end: now - 4 * MINUTE,
        tool: call(held),
      }),
    );
    await approve();
    await scan();
    expect((await stats()).outcomes).toEqual([
      { harness: "claude", tasks: 2, merged: 1, done: 1, neededHuman: 1, reviewRounds: 2 },
    ]);
  });

  it("keeps no message text in its index", async () => {
    const now = Date.now();
    put(
      claudeFile("-t", "t"),
      claudeLog({ id: "t", cwd: f.repo, start: now - 2 * MINUTE, end: now - MINUTE }),
    );
    put(
      join(user, ".omp", "agent", "sessions", "-t", "2026-12-10T10-00-00-000Z_o.jsonl"),
      jsonl([
        { type: "title", title: SECRET },
        { type: "session", id: "o", cwd: f.repo, timestamp: iso(now - MINUTE) },
        {
          type: "message",
          timestamp: iso(now),
          message: {
            role: "assistant",
            model: "m",
            usage: { input: 1, output: 1 },
            content: [{ type: "text", text: SECRET }],
          },
        },
      ]),
    );
    await approve();
    await scan();
    expect((await list()).total).toBe(2);
    const dir = join(f.home, "sessions");
    const files = readdirSync(dir);
    expect(files).toContain("index.db");
    for (const name of files) {
      const bytes = readFileSync(join(dir, name));
      expect(bytes.includes(Buffer.from("zebra")), name).toBe(false);
    }
    const db = new DatabaseSync(join(dir, "index.db"), { readOnly: true });
    try {
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
        name: string;
      }[];
      for (const { name } of tables) {
        const text = JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all());
        expect(text, name).not.toContain("zebra");
      }
    } finally {
      db.close();
    }
  });
});
