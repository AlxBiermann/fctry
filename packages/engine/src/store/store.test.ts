import { copyFileSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FctryError, PLUGIN_ENABLE_COUNTER_KEY, pluginApprovedShaKey } from "@fctry/core";
import type { Store, NewTask } from "../types.ts";
import {
  MIGRATIONS_DIR,
  MIGRATIONS_DIR_ENV,
  listMigrations,
  migrate,
  openStore,
  resolveMigrationsDir,
} from "./index.ts";

let dir: string;
let file: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fctry-store-"));
  file = join(dir, "fctry.db");
  store = openStore(file);
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

function addProject(id = "aletha", repoPath = `/repos/${id}`) {
  return store.projects.insert({
    id,
    name: id,
    repoPath,
    defaultBranch: "main",
    harness: "claude",
    settings: { worktrees: true, autoLaunch: { reviewer: true, worker: false }, agents: {} },
  });
}

function newTask(overrides: Partial<NewTask> = {}): NewTask {
  return {
    id: "B-1",
    project_id: "aletha",
    kind: "build",
    process_id: "core/build",
    stage: "ready",
    status: "active",
    title: "Retry on timeout",
    priority: 2,
    ticket: null,
    input: null,
    spec_md: null,
    spec_frozen_hash: null,
    spec_frozen_at: null,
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
    started_at: null,
    finished_at: null,
    ...overrides,
  };
}

describe("migrations", () => {
  it("applies every migration once; reopening and migrating again is a no-op", () => {
    store.close();
    const db = new DatabaseSync(file);
    expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(
      listMigrations(MIGRATIONS_DIR).length,
    );
    expect(migrate(db)).toEqual([]);
    db.close();
    store = openStore(file);
    addProject();
    store.close();
    store = openStore(file);
    expect(store.projects.list().map((project) => project.id)).toEqual(["aletha"]);
  });

  it("keeps the decisions of a version 1 database as answered ones", () => {
    const first = join(dir, "first");
    mkdirSync(first);
    copyFileSync(join(MIGRATIONS_DIR, "001-initial.sql"), join(first, "001-initial.sql"));
    const db = new DatabaseSync(join(dir, "old.db"));
    migrate(db, first);
    db.exec(
      `INSERT INTO decisions (id, task_id, kind, question, answer, ref, created_at)
       VALUES ('d1', 'F-1', 'decision', 'Retry?', 'Yes', NULL, '2026-01-01T00:00:00.000Z')`,
    );
    migrate(db);
    expect(db.prepare("SELECT * FROM decisions").all()).toEqual([
      {
        id: "d1",
        task_id: "F-1",
        kind: "decision",
        question: "Retry?",
        answer: "Yes",
        recommended: null,
        ref: null,
        created_at: "2026-01-01T00:00:00.000Z",
        answered_at: "2026-01-01T00:00:00.000Z",
      },
    ]);
    db.close();
  });

  it("keeps the previous conversation behind a failed start when upgrading from v4", () => {
    const prior = join(dir, "prior");
    mkdirSync(prior);
    for (const migration of listMigrations(MIGRATIONS_DIR).slice(0, 4)) {
      copyFileSync(migration.file, join(prior, basename(migration.file)));
    }
    const old = join(dir, "v4.db");
    store.close();
    const db = new DatabaseSync(old);
    migrate(db, prior);
    db.exec(`
      INSERT INTO projects (id, name, repo_path, default_branch, harness, settings_json, created_at)
      VALUES ('aletha','aletha','/repos/aletha','main','claude','{}','2026-01-01T12:00:00.000Z');
      INSERT INTO tasks (id,project_id,kind,process_id,stage,status,title,created_at,updated_at)
      VALUES ('B-1','aletha','build','core/build','ready','active','Retry',
              '2026-01-01T12:00:00.000Z','2026-01-01T12:00:00.000Z');
    `);
    const insert = db.prepare(`INSERT INTO agent_runs
      (id, task_id, project_id, title, role, runtime, harness, cwd, identity, state,
       started_at, last_seen_at, ended_at, permissions_json, capabilities_json)
      VALUES (?, 'B-1', 'aletha', 'Retry', 'worker', 'pi', 'pi', '/repo', 'pi', 'failed',
              ?, ?, ?, '[]', ?)`);
    const at = "2026-01-01T12:00:00.000Z";
    const capabilities = {
      resume: false,
      steering: false,
      followUp: false,
      approvals: false,
      terminalAttach: false,
      interrupt: false,
      stop: true,
    };
    for (const streaming of [true, false]) {
      insert.run(
        streaming ? "session" : "attempt",
        at,
        at,
        at,
        JSON.stringify({ ...capabilities, streaming }),
      );
    }
    db.close();
    store = openStore(old);
    expect(store.tasks.get("B-1")?.automation_held).toBe(false);
    expect(store.agentRuns.get("attempt")?.attachedAt).toBeNull();
    expect(store.agentRuns.conversation("B-1", "worker")).toMatchObject({
      id: "session",
      attachedAt: at,
    });
  });

  it("opens with WAL and foreign keys on", () => {
    store.close();
    const db = new DatabaseSync(file);
    expect(db.prepare("PRAGMA journal_mode").get()?.journal_mode).toBe("wal");
    db.close();
    store = openStore(file);
    expect(() => store.tasks.insert(newTask({ project_id: "missing" }))).toThrow(/FOREIGN KEY/);
  });

  it("rejects a gap in the numbering and a database newer than the files", () => {
    const migrations = join(dir, "migrations");
    mkdirSync(migrations);
    writeFileSync(join(migrations, "001-a.sql"), "CREATE TABLE a (x);");
    writeFileSync(join(migrations, "003-c.sql"), "CREATE TABLE c (x);");
    expect(() => listMigrations(migrations)).toThrow(/expected 2/);

    rmSync(join(migrations, "003-c.sql"));
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA user_version = 5");
    expect(() => migrate(db, migrations)).toThrow(/schema version 5/);
    db.close();
  });

  it("takes the migrations directory from FCTRY_MIGRATIONS_DIR, an explicit one first", () => {
    const fromEnv = join(dir, "env-migrations");
    const explicit = join(dir, "explicit-migrations");
    mkdirSync(fromEnv);
    mkdirSync(explicit);
    writeFileSync(join(fromEnv, "001-env.sql"), "CREATE TABLE from_env (x);");
    writeFileSync(join(explicit, "001-explicit.sql"), "CREATE TABLE from_explicit (x);");
    vi.stubEnv(MIGRATIONS_DIR_ENV, fromEnv);
    try {
      expect(resolveMigrationsDir()).toBe(fromEnv);
      expect(resolveMigrationsDir(explicit)).toBe(explicit);
      const tables = (path: string) => {
        const db = new DatabaseSync(path);
        const names = db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
          .all()
          .map((row) => row.name);
        db.close();
        return names;
      };
      openStore(join(dir, "env.db")).close();
      expect(tables(join(dir, "env.db"))).toEqual(["from_env"]);
      openStore(join(dir, "explicit.db"), { migrationsDir: explicit }).close();
      expect(tables(join(dir, "explicit.db"))).toEqual(["from_explicit"]);

      const missing = join(dir, "nowhere");
      vi.stubEnv(MIGRATIONS_DIR_ENV, missing);
      expect(() => openStore(join(dir, "missing.db"))).toThrow(
        `No migrations directory at ${missing}. Set FCTRY_MIGRATIONS_DIR`,
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("rolls a failing migration back entirely", () => {
    const migrations = join(dir, "migrations");
    mkdirSync(migrations);
    writeFileSync(join(migrations, "001-a.sql"), "CREATE TABLE a (x);");
    writeFileSync(join(migrations, "002-b.sql"), "CREATE TABLE b (x); CREATE TABLE a (y);");
    const db = new DatabaseSync(":memory:");
    expect(() => migrate(db, migrations)).toThrow(/already exists/);
    expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(1);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'b'").get()).toBeUndefined();
    db.close();
  });
});

describe("transactions and events", () => {
  it("commits the change and its event together", () => {
    addProject();
    store.tasks.insert(newTask());
    store.transaction(() => {
      store.tasks.update("B-1", { stage: "building" });
      store.events.append({
        projectId: "aletha",
        taskId: "B-1",
        type: "task.stage_changed",
        actor: "cli",
        data: { from: "ready", to: "building", forced: false },
      });
    });
    expect(store.tasks.get("B-1")?.stage).toBe("building");
    expect(store.events.listByTask("B-1").map((event) => event.type)).toEqual([
      "task.stage_changed",
    ]);
  });

  it("rolls back both the change and its event when the function throws", () => {
    addProject();
    store.tasks.insert(newTask());
    expect(() =>
      store.transaction(() => {
        store.tasks.update("B-1", { stage: "building" });
        store.events.append({
          projectId: "aletha",
          taskId: "B-1",
          type: "task.note",
          actor: "cli",
          data: { text: "moved" },
        });
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(store.tasks.get("B-1")?.stage).toBe("ready");
    expect(store.events.latestId()).toBe(0);
  });

  it("nests: an inner failure that the outer catches rolls back only the inner part", () => {
    addProject();
    store.tasks.insert(newTask());
    store.transaction(() => {
      store.tasks.update("B-1", { title: "Outer" });
      try {
        store.transaction(() => {
          store.tasks.update("B-1", { stage: "building" });
          throw new Error("inner");
        });
      } catch {
        // the outer transaction goes on
      }
      store.transaction(() => store.tasks.update("B-1", { priority: 1 }));
    });
    const task = store.tasks.get("B-1");
    expect(task?.title).toBe("Outer");
    expect(task?.stage).toBe("ready");
    expect(task?.priority).toBe(1);
  });

  it("rolls the outer transaction back when it throws after a nested one released", () => {
    addProject();
    store.tasks.insert(newTask());
    expect(() =>
      store.transaction(() => {
        store.transaction(() => store.tasks.update("B-1", { stage: "building" }));
        throw new Error("outer");
      }),
    ).toThrow("outer");
    expect(store.tasks.get("B-1")?.stage).toBe("ready");
    // The store stays usable after the rollback.
    store.transaction(() => store.tasks.update("B-1", { stage: "building" }));
    expect(store.tasks.get("B-1")?.stage).toBe("building");
  });

  it("refuses an async function before running any of it", () => {
    addProject();
    let ran = false;
    expect(() =>
      store.transaction(async () => {
        ran = true;
        await Promise.resolve();
      }),
    ).toThrow(/synchronous/);
    expect(ran).toBe(false);
    // No transaction was left open.
    store.transaction(() => store.tasks.insert(newTask()));
    expect(store.tasks.get("B-1")?.id).toBe("B-1");
  });

  it("rolls back a plain function that returned a promise", () => {
    addProject();
    expect(() =>
      store.transaction(() => {
        store.tasks.insert(newTask());
        return Promise.reject(new Error("late"));
      }),
    ).toThrow(/synchronous/);
    expect(store.tasks.get("B-1")).toBeNull();
  });

  it("orders events by id and filters them", () => {
    addProject();
    addProject("other");
    const first = store.events.append({
      projectId: "aletha",
      taskId: null,
      type: "project.added",
      actor: "ui",
      data: { name: "aletha", repoPath: "/repos/aletha" },
    });
    const second = store.events.append({
      projectId: "other",
      taskId: "B-2",
      type: "task.note",
      actor: "agent",
      data: { text: "hello" },
    });
    const third = store.events.append({
      projectId: "aletha",
      taskId: "B-1",
      type: "task.note",
      actor: "plugin:dependabot",
      data: { text: "again" },
    });
    expect(first.id).toBeLessThan(second.id);
    expect(second.id).toBeLessThan(third.id);
    expect(first.ts).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(third).toEqual({
      id: third.id,
      ts: third.ts,
      projectId: "aletha",
      taskId: "B-1",
      type: "task.note",
      actor: "plugin:dependabot",
      data: { text: "again" },
    });

    expect(store.events.since(first.id).map((event) => event.id)).toEqual([second.id, third.id]);
    expect(store.events.since(0, 2).map((event) => event.id)).toEqual([first.id, second.id]);
    expect(store.events.listByTask("B-1").map((event) => event.id)).toEqual([third.id]);
    expect(store.events.listByTask("B-1", third.id)).toEqual([]);
    expect(store.events.list({ projectId: "aletha" }).map((event) => event.id)).toEqual([
      first.id,
      third.id,
    ]);
    expect(store.events.list({ types: ["task.note"] }).map((event) => event.id)).toEqual([
      second.id,
      third.id,
    ]);
    expect(store.events.list({ from: "2999-01-01T00:00:00.000Z" })).toEqual([]);
    expect(store.events.latestId()).toBe(third.id);
    expect(store.events.countByTask("B-1")).toBe(1);
    expect(store.events.pageByTask("B-1", 10).map((event) => event.id)).toEqual([third.id]);
    expect(store.events.pageByTask("B-1", 10, third.id)).toEqual([]);
  });
});

describe("meta", () => {
  it("increments counters per prefix, starting at 1", () => {
    expect(store.meta.nextCounter("B")).toBe(1);
    expect(store.meta.nextCounter("B")).toBe(2);
    expect(store.meta.nextCounter("F")).toBe(1);
    expect(store.meta.nextCounter("B")).toBe(3);
    expect(store.meta.get("counter:B")).toBe("3");
    expect(store.meta.nextCounter("plugin-enable")).toBe(1);
    expect(store.meta.get(PLUGIN_ENABLE_COUNTER_KEY)).toBe("1");
  });

  it("gets and overwrites values", () => {
    expect(store.meta.get("x")).toBeNull();
    store.meta.set("x", "1");
    store.meta.set("x", "2");
    expect(store.meta.get("x")).toBe("2");
  });
});

describe("projects", () => {
  it("round-trips, updates and looks up by path", () => {
    const project = addProject();
    expect(project.createdAt).toMatch(/Z$/);
    expect(store.projects.get("aletha")).toEqual(project);
    expect(store.projects.getByPath("/repos/aletha")).toEqual(project);
    expect(store.projects.getByPath("/repos/none")).toBeNull();
    const updated = store.projects.update("aletha", {
      name: "Aletha",
      settings: { worktrees: false, autoLaunch: { reviewer: false, worker: true }, agents: {} },
    });
    expect(updated.name).toBe("Aletha");
    expect(updated.settings).toEqual({
      worktrees: false,
      autoLaunch: { reviewer: false, worker: true },
      agents: {},
    });
    expect(store.projects.get("aletha")).toEqual(updated);
  });

  it("refuses a second project on the same repository path", () => {
    addProject("one", "/repos/same");
    expect(() => addProject("two", "/repos/same")).toThrow(/UNIQUE/);
  });

  it("deletes the project with every row that belongs to it, and nothing else", () => {
    addProject();
    addProject("other");
    store.tasks.insert(newTask());
    store.tasks.insert(newTask({ id: "B-2", project_id: "other" }));
    for (const taskId of ["B-1", "B-2"]) {
      store.sessions.insert({
        taskId,
        role: "worker",
        agentLabel: null,
        harness: null,
        cwd: null,
      });
      store.feedback.insert({ taskId, source: "human", body: "x", file: null, line: null });
      store.events.append({
        projectId: null,
        taskId,
        type: "task.note",
        actor: "cli",
        data: { text: "x" },
      });
    }
    store.plugins.upsert({
      id: "local",
      scope: "project",
      projectId: "aletha",
      path: "/repos/aletha/.fctry/plugins/local",
      version: "0.1.0",
      enabled: true,
      approved: true,
      state: "enabled",
      error: null,
      loadedAt: null,
    });
    store.pluginKv.set("local", "k", 1);
    store.meta.set(pluginApprovedShaKey("local"), "{}");

    store.projects.delete("aletha");

    expect(store.projects.list().map((project) => project.id)).toEqual(["other"]);
    expect(store.tasks.list().map((task) => task.id)).toEqual(["B-2"]);
    expect(store.sessions.listByTask("B-1")).toEqual([]);
    expect(store.sessions.listByTask("B-2")).toHaveLength(1);
    expect(store.feedback.listByTask("B-1")).toEqual([]);
    expect(store.events.listByTask("B-1")).toEqual([]);
    expect(store.events.listByTask("B-2")).toHaveLength(1);
    expect(store.plugins.get("local")).toBeNull();
    expect(store.pluginKv.list("local")).toEqual([]);
    expect(store.meta.get(pluginApprovedShaKey("local"))).toBeNull();
  });

  it("reports not_found when updating a missing project", () => {
    expect(() => store.projects.update("nope", { name: "x" })).toThrow(FctryError);
  });
});

describe("tasks", () => {
  beforeEach(() => {
    addProject();
  });

  it("round-trips every column including the JSON ones", () => {
    const inserted = store.tasks.insert(
      newTask({
        ticket: {
          source: "github:o/r#12",
          externalId: "12",
          title: "Retry",
          body: "Body",
          labels: ["bug"],
        },
        input: { class: "missing-test" },
        spec_md: "## Goal\nx",
        pr: { number: 413, url: "https://x/413", state: "open", ci: "passing", comments: 2 },
        agent: { label: "claude", harness: "claude", herdrName: "fctry-b1-w", state: "working" },
        worktree_path: "/w/B-1",
        branch: "fctry/b-1-retry",
        base_ref: "main",
        parent_task_id: "F-3",
      }),
    );
    expect(inserted.created_at).toBe(inserted.updated_at);
    expect(store.tasks.get("B-1")).toEqual(inserted);
    expect(inserted.pr).toEqual({
      number: 413,
      url: "https://x/413",
      state: "open",
      ci: "passing",
      comments: 2,
    });
    expect(inserted.ticket?.labels).toEqual(["bug"]);
  });

  it("updates only the patched columns and can clear a JSON column", () => {
    store.tasks.insert(newTask({ agent: { label: "a", harness: "claude" }, spec_md: "keep" }));
    const updated = store.tasks.update("B-1", { agent: null, fix_rounds: 2 });
    expect(updated.agent).toBeNull();
    expect(updated.fix_rounds).toBe(2);
    expect(updated.spec_md).toBe("keep");
    expect(() => store.tasks.update("B-9", { title: "x" })).toThrow(/Task B-9 not found/);
  });

  it("lists by filter, statuses as a list", () => {
    store.tasks.insert(newTask({ id: "B-1" }));
    store.tasks.insert(newTask({ id: "B-2", status: "paused", stage: "building" }));
    store.tasks.insert(
      newTask({ id: "F-1", kind: "refine", process_id: "core/refine", stage: "inbox" }),
    );
    store.tasks.insert(newTask({ id: "B-3", status: "done", parent_task_id: "F-1" }));
    const ids = (filter: Parameters<Store["tasks"]["list"]>[0]) =>
      store.tasks.list(filter).map((task) => task.id);
    expect(ids({})).toEqual(["B-1", "B-2", "F-1", "B-3"]);
    expect(ids({ kind: "refine" })).toEqual(["F-1"]);
    expect(ids({ processId: "core/build", stage: "ready" })).toEqual(["B-1", "B-3"]);
    expect(ids({ status: "paused" })).toEqual(["B-2"]);
    expect(ids({ status: ["paused", "done"] })).toEqual(["B-2", "B-3"]);
    expect(ids({ status: [] })).toEqual([]);
    expect(ids({ parentTaskId: "F-1" })).toEqual(["B-3"]);
    expect(ids({ projectId: "other" })).toEqual([]);
    // A limit keeps the newest tasks, still listed oldest first.
    expect(ids({ limit: 2 })).toEqual(["F-1", "B-3"]);
    expect(ids({ processId: "core/build", limit: 1 })).toEqual(["B-3"]);
  });

  it("finds a ticket only on a task that is not cancelled", () => {
    const ticket = { source: "linear:ABC-1", externalId: "ABC-1", title: "T", body: "" };
    store.tasks.insert(newTask({ id: "B-1", ticket, status: "cancelled" }));
    expect(store.tasks.findByTicket("aletha", "linear:ABC-1", "ABC-1")).toBeNull();
    store.tasks.insert(newTask({ id: "B-2", ticket }));
    expect(store.tasks.findByTicket("aletha", "linear:ABC-1", "ABC-1")?.id).toBe("B-2");
    expect(store.tasks.findByTicket("aletha", "linear:ABC-1", "ABC-2")).toBeNull();
  });

  it("finds a task by its worktree or a directory inside it, never by a sibling prefix", () => {
    store.tasks.insert(newTask({ id: "B-1", worktree_path: "/w/r-worktrees/B-1" }));
    store.tasks.insert(newTask({ id: "B-10", worktree_path: "/w/r-worktrees/B-10" }));
    expect(store.tasks.findByWorktree("/w/r-worktrees/B-1")?.id).toBe("B-1");
    expect(store.tasks.findByWorktree("/w/r-worktrees/B-1/src/lib/")?.id).toBe("B-1");
    expect(store.tasks.findByWorktree("/w/r-worktrees/B-10/src")?.id).toBe("B-10");
    expect(store.tasks.findByWorktree("/w/r-worktrees")).toBeNull();
  });
});

describe("task records", () => {
  beforeEach(() => {
    addProject();
    store.tasks.insert(newTask());
  });

  it("sessions: open, list open by role, end", () => {
    const worker = store.sessions.insert({
      taskId: "B-1",
      role: "worker",
      agentLabel: "claude",
      harness: "claude",
      cwd: "/w/B-1",
    });
    const reviewer = store.sessions.insert({
      taskId: "B-1",
      role: "reviewer",
      agentLabel: null,
      harness: null,
      cwd: null,
    });
    expect(store.sessions.get(worker.id)).toEqual(worker);
    expect(worker.endedAt).toBeNull();
    expect(store.sessions.listOpen("B-1", "reviewer")).toEqual([reviewer]);
    const ended = store.sessions.end(worker.id, "paused");
    expect(ended.endReason).toBe("paused");
    expect(ended.endedAt).not.toBeNull();
    expect(store.sessions.listOpen("B-1")).toEqual([reviewer]);
    expect(store.sessions.listByTask("B-1").map((session) => session.id)).toEqual([
      worker.id,
      reviewer.id,
    ]);
  });

  it("handovers: latest, newest first, consume", () => {
    const body = { summary: "s", done: ["a"], next: ["b"], openQuestions: [], files: ["x.ts"] };
    const first = store.handovers.insert({
      taskId: "B-1",
      sessionId: null,
      by: "cli",
      body,
      git: null,
    });
    const second = store.handovers.insert({
      taskId: "B-1",
      sessionId: "s1",
      by: "claude",
      body: { ...body, summary: "t" },
      git: { branch: "fctry/b-1", head: "abc", dirty: true },
    });
    expect(store.handovers.latest("B-1")).toEqual(second);
    expect(store.handovers.listByTask("B-1").map((handover) => handover.id)).toEqual([
      second.id,
      first.id,
    ]);
    expect(store.handovers.consume(second.id).consumedAt).not.toBeNull();
    expect(store.handovers.latest("B-2")).toBeNull();
  });

  it("gate runs: running until finished, latest and history", () => {
    const run = store.gateRuns.insert({
      taskId: "B-1",
      trigger: "stage",
      finishedAt: null,
      changeKey: "k1",
      head: "abc",
      configSha: null,
      green: null,
      checks: [
        { id: "lint", status: "wait", lines: [], fix: null, reason: null, durationMs: null },
      ],
      report: null,
    });
    expect(store.gateRuns.running("B-1")).toEqual(run);
    const finished = store.gateRuns.update(run.id, {
      finishedAt: "2026-12-09T10:00:00.000Z",
      green: false,
      checks: [
        {
          id: "lint",
          status: "fail",
          lines: ["x"],
          fix: "pnpm lint --fix",
          reason: null,
          durationMs: 12,
        },
      ],
      report: "✖ lint\nx\nfix: pnpm lint --fix\ngate: RED (lint)",
    });
    expect(finished.green).toBe(false);
    expect(store.gateRuns.get(run.id)).toEqual(finished);
    expect(store.gateRuns.running("B-1")).toBeNull();
    expect(store.gateRuns.latest("B-1")).toEqual(finished);
    expect(store.gateRuns.listByTask("B-1")).toEqual([finished]);
  });

  it("proofs: a given id is kept, booleans round-trip", () => {
    const proof = store.proofs.insert({
      id: "proof-1",
      taskId: "B-1",
      criterionId: "P1",
      kind: "command",
      claim: "ok file exists",
      command: "test -f ok.txt",
      expectExit: 0,
      expectOutput: null,
      exitCode: 1,
      passed: false,
      transcriptPath: "transcripts/B-1/proof-1.txt",
      artifactPath: null,
      mime: null,
      caption: null,
      changeKey: "k1",
    });
    expect(proof.id).toBe("proof-1");
    expect(proof.passed).toBe(false);
    const shot = store.proofs.insert({
      taskId: "B-1",
      criterionId: null,
      kind: "screenshot",
      claim: null,
      command: null,
      expectExit: null,
      expectOutput: null,
      exitCode: null,
      passed: true,
      transcriptPath: null,
      artifactPath: "artifacts/B-1/abc.png",
      mime: "image/png",
      caption: "Board",
      changeKey: "k1",
    });
    expect(shot.passed).toBe(true);
    expect(store.proofs.get("proof-1")).toEqual(proof);
    expect(store.proofs.listByTask("B-1").map((p) => p.id)).toEqual([shot.id, proof.id]);
  });

  it("reviews: rounds oldest first, latest, finding updates", () => {
    const finding = {
      id: "R1-F1",
      severity: "major" as const,
      file: "src/a.ts",
      line: 3,
      summary: "Missing check",
      resolution: null,
      post: null,
    };
    const first = store.reviews.insert({
      taskId: "B-1",
      round: 1,
      sessionId: "s1",
      reviewer: "claude",
      verdict: "changes-requested",
      changeKey: "k1",
      findings: [finding],
    });
    const second = store.reviews.insert({
      taskId: "B-1",
      round: 2,
      sessionId: "s2",
      reviewer: "claude",
      verdict: "approve",
      changeKey: "k2",
      findings: [],
    });
    expect(store.reviews.listByTask("B-1").map((review) => review.round)).toEqual([1, 2]);
    expect(store.reviews.latest("B-1")).toEqual(second);
    const updated = store.reviews.updateFindings(first.id, [{ ...finding, resolution: "fixed" }]);
    expect(updated.findings[0]?.resolution).toBe("fixed");
    expect(store.reviews.get(first.id)).toEqual(updated);
  });

  it("feedback: open and resolved filters", () => {
    const open = store.feedback.insert({
      taskId: "B-1",
      source: "github",
      body: "Rename",
      file: "a.ts",
      line: 4,
    });
    const done = store.feedback.insert({
      taskId: "B-1",
      source: "human",
      body: "Retry",
      file: null,
      line: null,
    });
    const resolved = store.feedback.resolve(done.id);
    expect(resolved.resolvedAt).not.toBeNull();
    expect(store.feedback.get(open.id)).toEqual(open);
    expect(store.feedback.listByTask("B-1", { open: true })).toEqual([open]);
    expect(store.feedback.listByTask("B-1", { open: false })).toEqual([resolved]);
    expect(store.feedback.listByTask("B-1")).toHaveLength(2);
  });

  it("decisions: newest first, open questions answered later", () => {
    const a = store.decisions.insert({
      taskId: "B-1",
      kind: "term",
      question: null,
      answer: "Gate",
      recommended: null,
      ref: null,
    });
    expect(a.answeredAt).toBe(a.createdAt);
    const b = store.decisions.insert({
      taskId: "B-1",
      kind: "adr",
      question: "Store?",
      answer: "SQLite",
      recommended: null,
      ref: "docs/adr/0001.md",
    });
    expect(store.decisions.listByTask("B-1")).toEqual([b, a]);
    const open = store.decisions.insert({
      taskId: "B-1",
      kind: "decision",
      question: "Retry how often?",
      answer: null,
      recommended: "Three times",
      ref: null,
    });
    expect(open).toMatchObject({ answer: null, answeredAt: null });
    const answered = store.decisions.answer(open.id, "Twice");
    expect(answered).toMatchObject({ answer: "Twice", recommended: "Three times" });
    expect(answered.answeredAt).not.toBeNull();
    expect(store.decisions.get(open.id)).toEqual(answered);
  });
});

describe("improve records", () => {
  it("corrections: classify, filter and rule a class", () => {
    const a = store.corrections.insert({
      projectId: "aletha",
      taskId: "B-1",
      class: "unclassified",
      source: "task:B-1/escalation",
      note: "Gate is still red",
      rule: null,
    });
    const b = store.corrections.insert({
      projectId: "aletha",
      taskId: "B-2",
      class: "missing-test",
      source: "task:B-2/human",
      note: "No test",
      rule: null,
    });
    expect(store.corrections.update(a.id, { class: "missing-test" }).class).toBe("missing-test");
    expect(store.corrections.list({ class: "missing-test" }).map((c) => c.id)).toEqual([
      a.id,
      b.id,
    ]);
    expect(store.corrections.list({ taskId: "B-2" })).toEqual([b]);
    expect(store.corrections.setRule("missing-test", "lint:require-test")).toBe(2);
    expect(store.corrections.get(b.id)?.rule).toBe("lint:require-test");
  });

  it("errors: newest first, resolved filter", () => {
    const a = store.errors.insert({
      projectId: null,
      taskId: null,
      source: "herdr",
      message: "gone",
      detail: null,
    });
    const b = store.errors.insert({
      projectId: "aletha",
      taskId: "B-1",
      source: "plugin:demo",
      message: "threw",
      detail: "stack",
    });
    store.errors.resolve(a.id);
    expect(store.errors.list().map((e) => e.id)).toEqual([b.id, a.id]);
    expect(store.errors.list({ resolved: false })).toEqual([b]);
    expect(store.errors.list({ resolved: true }).map((e) => e.id)).toEqual([a.id]);
    expect(store.errors.list({ projectId: "aletha" })).toEqual([b]);
  });
});

describe("plugins", () => {
  const record = {
    id: "demo",
    scope: "global" as const,
    projectId: null,
    path: "/home/plugins/demo",
    version: "0.1.0",
    enabled: false,
    approved: false,
    state: "needs_approval" as const,
    error: null,
    loadedAt: null,
  };

  it("upserts, updates and deletes with its kv and approval", () => {
    expect(store.plugins.upsert(record)).toEqual(record);
    const replaced = store.plugins.upsert({ ...record, version: "0.2.0" });
    expect(replaced.version).toBe("0.2.0");
    expect(store.plugins.list()).toEqual([replaced]);
    const enabled = store.plugins.update("demo", {
      enabled: true,
      approved: true,
      state: "enabled",
    });
    expect(enabled).toEqual({ ...replaced, enabled: true, approved: true, state: "enabled" });
    store.pluginKv.set("demo", "a", { n: 1 });
    store.meta.set(pluginApprovedShaKey("demo"), "{}");
    store.plugins.delete("demo");
    expect(store.plugins.get("demo")).toBeNull();
    expect(store.pluginKv.get("demo", "a")).toBeUndefined();
    expect(store.meta.get(pluginApprovedShaKey("demo"))).toBeNull();
  });

  it("kv: JSON values, prefix list, delete, clear, per plugin", () => {
    store.pluginKv.set("demo", "seen:1", { at: 1 });
    store.pluginKv.set("demo", "seen:2", [1, 2]);
    store.pluginKv.set("demo", "other", "x");
    store.pluginKv.set("demo", "other", false);
    store.pluginKv.set("else", "seen:3", 3);
    expect(store.pluginKv.get("demo", "seen:1")).toEqual({ at: 1 });
    expect(store.pluginKv.get("demo", "other")).toBe(false);
    expect(store.pluginKv.list("demo", "seen:")).toEqual(["seen:1", "seen:2"]);
    expect(store.pluginKv.list("demo")).toEqual(["other", "seen:1", "seen:2"]);
    store.pluginKv.set("demo", "other", undefined);
    store.pluginKv.delete("demo", "seen:1");
    expect(store.pluginKv.list("demo")).toEqual(["seen:2"]);
    store.pluginKv.clear("demo");
    expect(store.pluginKv.list("demo")).toEqual([]);
    expect(store.pluginKv.get("else", "seen:3")).toBe(3);
  });
});
