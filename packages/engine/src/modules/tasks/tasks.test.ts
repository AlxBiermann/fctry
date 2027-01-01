import { existsSync, lstatSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FctryError,
  NO_HANDOVER_NEXT,
  TASK_GET_EVENTS,
  boardSchema,
  briefSchema,
  dashboardSchema,
  taskDetailSchema,
} from "@fctry/core";
import type {
  AgentsView,
  Brief,
  Config,
  Decision,
  Project,
  Review,
  SettingsView,
  SpecView,
  Task,
  TaskDetail,
  TaskSummary,
} from "@fctry/core";
import { settled } from "../../engine.ts";
import { currentChangeKey } from "../../flow.ts";
import { diffBlob } from "./diff.ts";
import { SPEC, fixture, gitIn } from "./test-helpers.ts";
import type { Fixture } from "./test-helpers.ts";

let f: Fixture;

beforeEach(async () => {
  f = await fixture();
});

afterEach(async () => {
  await f.cleanup();
});

async function rejects(promise: Promise<unknown>, code: string, message?: string) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(FctryError);
  expect((error as FctryError).code).toBe(code);
  if (message !== undefined) expect((error as FctryError).message).toBe(message);
  return error as FctryError;
}

async function addProject(): Promise<Project> {
  return f.call<Project>("project.add", { path: f.repo });
}

async function buildTask(title = "Retry on timeout"): Promise<string> {
  await addProject();
  const created = await f.call<{ id: string }>("task.create", {
    project: "demo",
    kind: "build",
    title,
    spec: SPEC,
  });
  return created.id;
}

const handover = {
  summary: "Half way through",
  done: ["wrote the parser"],
  next: ["write the tests"],
  openQuestions: [],
  files: ["src/parse.ts"],
};

const finding = { severity: "major", file: "src/a.ts", line: 3, summary: "Missing check" };

function detail(value: unknown): TaskDetail {
  return taskDetailSchema.parse(value);
}

function task(id: string): Task {
  const row = f.engine.store.tasks.get(id);
  if (row === null) throw new Error(`no task ${id}`);
  return row;
}

/** Puts the task in `reviewing` and opens a reviewer session there. */
async function reviewerSession(id: string): Promise<string> {
  f.moveTo(id, "reviewing");
  const brief = await f.call<Brief>("task.start", { id, role: "reviewer" }, "agent");
  return brief.sessionId;
}

describe("projects", () => {
  it("only lets humans browse immediate folders, including links to folders but not files", async () => {
    const path = join(f.root, "My projects");
    mkdirSync(join(path, "zebra", "nested"), { recursive: true });
    mkdirSync(join(path, ".hidden"));
    writeFileSync(join(path, "notes"), "private");
    symlinkSync(f.repo, join(path, "app"));
    symlinkSync(join(path, "notes"), join(path, "file link"));
    symlinkSync(join(path, "missing"), join(path, "broken"));

    await rejects(f.call("project.browse", { path }, "agent"), "forbidden_actor");
    await rejects(f.call("project.browse", { path }, "plugin:demo"), "forbidden_actor");
    expect(await f.call("project.browse", { path }, "ui")).toEqual({
      path,
      folders: ["app", "zebra"],
    });
    const visible = await f.call<{ folders: string[] }>("project.browse", { path, hidden: true });
    expect(visible.folders).toEqual(expect.arrayContaining([".hidden", "app", "zebra"]));
    expect(await f.call("project.browse", { path: join(path, "app") })).toEqual({
      path: join(path, "app"),
      folders: [],
    });
    expect(await f.call("project.list", {})).toEqual([]);
  });

  it("refuses relative paths, missing folders and files when browsing", async () => {
    for (const path of [".", join(f.root, "missing"), join(f.repo, "README.md")]) {
      await rejects(f.call("project.browse", { path }, "ui"), "invalid_input");
    }
  });

  it("adds a repository with a slug id and its branch, and refuses a second add", async () => {
    const project = await addProject();
    expect(project).toMatchObject({
      id: "demo",
      name: "demo",
      repoPath: f.repo,
      defaultBranch: "main",
    });
    expect(project.settings).toEqual({
      worktrees: true,
      autoLaunch: { reviewer: true, worker: false },
      agents: {},
    });
    await rejects(f.call("project.add", { path: f.repo, id: "other" }), "conflict");
    await rejects(f.call("project.add", { path: f.root }), "invalid_input");
  });

  it("gives a new project the projectDefaults of config.json", async () => {
    await f.call<Config>("settings.set", {
      projectDefaults: {
        harness: "codex --model o3",
        worktrees: false,
        autoLaunch: { worker: true },
      },
    });
    const project = await addProject();
    expect(project.harness).toBe("codex --model o3");
    expect(project.settings).toEqual({
      worktrees: false,
      autoLaunch: { reviewer: true, worker: true },
      agents: {},
    });
  });

  it("keeps the other project defaults on a partial settings.set", async () => {
    await f.call<Config>("settings.set", { projectDefaults: { harness: "codex" } });
    await f.call<Config>("settings.set", { projectDefaults: { autoLaunch: { reviewer: false } } });
    const config = await f.call<Config>("settings.set", {
      projectDefaults: { autoLaunch: { worker: true } },
    });
    expect(config.projectDefaults).toEqual({
      harness: "codex",
      worktrees: true,
      autoLaunch: { reviewer: false, worker: true },
    });
  });

  it("refuses a harness that is not a command line", async () => {
    await rejects(
      f.call("settings.set", { projectDefaults: { harness: 'claude --model "opus' } }),
      "invalid_input",
    );
    await addProject();
    await rejects(f.call("project.update", { id: "demo", harness: "''" }), "invalid_input");
  });

  it("reads a config.json without projectDefaults as the default project settings", async () => {
    writeFileSync(join(f.home, "config.json"), JSON.stringify({ port: 4790 }));
    const { config } = await f.call<SettingsView>("settings.get", {});
    expect(config.projectDefaults).toEqual({
      harness: "claude",
      worktrees: true,
      autoLaunch: { reviewer: true, worker: false },
    });
  });

  it("refuses to remove a project with open tasks, then removes it once they are cancelled", async () => {
    const id = await buildTask();
    await rejects(
      f.call("project.remove", { id: "demo" }),
      "conflict",
      "Project has 1 open tasks. Cancel them first.",
    );
    await f.call("task.cancel", { id });
    await f.call("project.remove", { id: "demo" });
    expect(f.engine.store.projects.get("demo")).toBeNull();
    expect(existsSync(f.repo)).toBe(true);
  });
});

describe("task create and import", () => {
  it("numbers tasks per prefix and picks the process from the kind", async () => {
    await addProject();
    const a = await f.call<{ id: string }>("task.create", {
      project: "demo",
      kind: "build",
      title: "A",
    });
    const b = await f.call<{ id: string }>("task.create", {
      project: "demo",
      kind: "build",
      title: "B",
    });
    const r = await f.call<{ id: string }>("task.create", {
      project: "demo",
      kind: "refine",
      title: "C",
    });
    expect([a.id, b.id, r.id]).toEqual(["B-1", "B-2", "F-1"]);
    expect(task("B-1")).toMatchObject({
      process_id: "core/build",
      stage: "ready",
      status: "active",
    });
    expect(task("F-1")).toMatchObject({ process_id: "core/refine", stage: "inbox" });
  });

  it("is idempotent per ticket source and externalId", async () => {
    await addProject();
    const ticket = (externalId?: string) => ({
      source: "github:o/r#12",
      title: "Bug",
      body: "It breaks",
      ...(externalId === undefined ? {} : { externalId }),
    });
    const tasks = [
      { kind: "refine", title: "Bug", ticket: ticket("12") },
      { kind: "refine", title: "No id", ticket: ticket() },
    ];
    const first = await f.call("task.import", { project: "demo", tasks });
    const second = await f.call("task.import", { project: "demo", tasks });
    expect(first).toEqual([
      { id: "F-1", existed: false },
      { id: "F-2", existed: false },
    ]);
    expect(second).toEqual([
      { id: "F-1", existed: true },
      { id: "F-3", existed: false },
    ]);
  });

  it("checks process input against its schema with the dotted path", async () => {
    await addProject();
    const error = await rejects(
      f.call("task.create", {
        project: "demo",
        kind: "maintain",
        title: "Bump",
        input: { pr: {} },
      }),
      "invalid_input",
    );
    expect(error.message).toContain("input.pr.number:");
  });
});

describe("task.start", () => {
  it("freezes the spec, leaves Ready and creates the worktree at the stated path and branch", async () => {
    const id = await buildTask();
    const brief = await f.call<Brief>(
      "task.start",
      { id, agent: { label: "claude-1", harness: "claude" } },
      "agent",
    );
    briefSchema.parse(brief);
    const path = join(f.root, "demo-worktrees", "B-1");
    expect(brief.task.stage).toBe("building");
    expect(brief.task.worktree).toEqual({
      path,
      branch: "fctry/b-1-retry-on-timeout",
      baseRef: "main",
    });
    expect(brief.skill).toEqual({ uri: "skill://core/build/SKILL.md", name: "build" });
    expect(brief.role).toBe("worker");
    expect(gitIn(path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("fctry/b-1-retry-on-timeout");
    expect(task(id).spec_frozen_hash).not.toBeNull();
    expect(task(id).agent).toEqual({ label: "claude-1", harness: "claude" });
    expect(brief.run).toBeNull();
    expect(brief).not.toHaveProperty("guidance");
  });

  it("resolves working preferences afresh on start and continue, independently of model selection", async () => {
    const id = await buildTask();
    const runtime = {
      worker: { kind: "t3", modelSelection: { instanceId: "local", model: "agent-1" } },
    };
    const guidance = "Compare two options before changing a public API.";
    const stages = { building: { codex: { effort: "high" } } };
    await f.call("settings.set", { agents: { "core/build": { guidance, stages } } });
    const first = briefSchema.parse(await f.call("task.start", { id }, "agent"));
    expect(first.guidance).toBe(guidance);
    expect(first.run).toEqual(stages.building);

    await f.call("task.pause", { id, handover }, "agent");
    const own = "Ask in German.\nKeep release notes in English.";
    await f.call("project.update", {
      id: "demo",
      settings: { agents: { "core/build": { runtime, guidance: own } } },
    });
    const second = briefSchema.parse(await f.call("task.continue", { id }, "agent"));
    expect(second.guidance).toBe(own);
    expect(second.handover?.body).toEqual(handover);
    expect(second.run).toEqual(stages.building);
    expect(second.task.stage).toBe(first.task.stage);

    await f.call("project.update", {
      id: "demo",
      settings: { agents: { "core/build": { runtime } } },
    });
    const settings = await f.call<AgentsView>("settings.agents", { project: "demo" });
    expect(settings.overrides?.["core/build"]).toEqual({ runtime });
    expect((await f.call<Brief>("task.continue", { id }, "agent")).guidance).toBe(guidance);
    await f.call("settings.set", { agents: { "core/build": { stages } } });
    expect(await f.call("task.start", { id }, "agent")).not.toHaveProperty("guidance");
  });

  it("gives the stage's model hints in the brief, the project's over those for all projects", async () => {
    const id = await buildTask();
    await f.call("settings.set", {
      agents: {
        "core/build": {
          stages: { building: { claude: { model: "opus" }, codex: { effort: "high" } } },
        },
      },
    });
    await f.call("project.update", {
      id: "demo",
      settings: {
        agents: { "core/build": { stages: { building: { claude: { model: "sonnet" } } } } },
      },
    });
    const brief = await f.call<Brief>("task.start", { id }, "agent");
    expect(brief.run).toEqual({ claude: { model: "sonnet" }, codex: { effort: "high" } });
  });

  it("refuses to leave Ready without a valid spec and creates no worktree", async () => {
    await addProject();
    await f.call("settings.set", {
      agents: { "core/build": { guidance: "Start building without a spec." } },
    });
    await f.call("task.create", { project: "demo", kind: "build", title: "No spec" });
    await rejects(f.call("task.start", { id: "B-1" }), "guard_failed");
    expect(task("B-1").stage).toBe("ready");
    expect(existsSync(join(f.root, "demo-worktrees", "B-1"))).toBe(false);
  });

  it("returns git's refusal as conflict when the worktree path is taken", async () => {
    const id = await buildTask();
    const path = join(f.root, "demo-worktrees", "B-1");
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "x"), "taken");
    await rejects(f.call("task.start", { id }), "conflict");
  });

  it("replaces an open session of the same role", async () => {
    const id = await buildTask();
    const first = await f.call<Brief>("task.start", { id }, "agent");
    const second = await f.call<Brief>("task.start", { id }, "agent");
    expect(f.engine.store.sessions.get(first.sessionId)?.endReason).toBe("replaced");
    expect(f.engine.store.sessions.get(second.sessionId)?.endedAt).toBeNull();
  });
});

describe("agents", () => {
  it("lists the processes with their stages and the values of the scope", async () => {
    await addProject();
    await f.call("settings.set", {
      agents: { "core/build": { harness: { reviewer: "claude --model opus" } } },
    });
    await f.call("project.update", {
      id: "demo",
      settings: { agents: { "core/build": { harness: { worker: "codex" } } } },
    });
    const all = await f.call<AgentsView>("settings.agents", {});
    expect(all.project).toBeNull();
    expect(all.overrides).toBeNull();
    expect(all.defaults).toEqual({
      "core/build": { harness: { reviewer: "claude --model opus" } },
    });
    const build = all.processes.find((process) => process.ref === "core/build");
    expect(build?.stages.find((stage) => stage.id === "reviewing")).toMatchObject({
      driver: "agent",
      role: "reviewer",
      skill: "core/review",
    });
    expect(build?.stages.find((stage) => stage.id === "pr")?.role).toBe("worker");
    expect(build?.stages.find((stage) => stage.id === "merged")?.driver).toBeNull();

    const own = await f.call<AgentsView>("settings.agents", { project: "demo" });
    expect(own.project).toEqual({ id: "demo", name: "demo", harness: "claude" });
    expect(own.overrides).toEqual({ "core/build": { harness: { worker: "codex" } } });
  });

  it("replaces a process's values, removes empty ones and keeps the other settings", async () => {
    await addProject();
    await f.call("project.update", { id: "demo", settings: { worktrees: false } });
    await f.call("project.update", {
      id: "demo",
      settings: { agents: { "core/build": { harness: { worker: "codex" } } } },
    });
    let project = await f.call<Project>("project.update", {
      id: "demo",
      settings: { agents: { "core/refine": { harness: { worker: "claude" } } } },
    });
    expect(project.settings.worktrees).toBe(false);
    expect(Object.keys(project.settings.agents)).toEqual(["core/build", "core/refine"]);
    project = await f.call<Project>("project.update", {
      id: "demo",
      settings: { agents: { "core/build": { harness: {}, stages: { building: {} } } } },
    });
    expect(Object.keys(project.settings.agents)).toEqual(["core/refine"]);
    const config = await f.call<Config>("settings.set", { agents: { "core/refine": null } });
    expect(config.agents).toEqual({});
  });

  it("refuses an unknown process and a model hint for a stage no agent works", async () => {
    await rejects(
      f.call("settings.set", { agents: { "core/nope": { harness: { worker: "claude" } } } }),
      "invalid_input",
      "agents: core/nope is not a process here",
    );
    await rejects(
      f.call("settings.set", {
        agents: { "core/build": { stages: { validating: { claude: { model: "opus" } } } } },
      }),
      "invalid_input",
      "agents.core/build.stages: validating is not an agent stage of core/build",
    );
    await rejects(
      f.call("settings.set", {
        agents: { "core/build": { stages: { building: { claude: {} } } } },
      }),
      "invalid_input",
    );
  });
});

describe("pause and continue", () => {
  it("pauses by a directory inside the worktree and continues with the handover", async () => {
    const id = await buildTask();
    const started = await f.call<Brief>(
      "task.start",
      { id, agent: { label: "claude-1", harness: "claude" } },
      "agent",
    );
    const worktree = started.task.worktree?.path ?? "";
    mkdirSync(join(worktree, "src"));
    writeFileSync(join(worktree, "src", "parse.ts"), "export {};\n");
    const paused = await f.call<{ id: string; status: string; handoverId: string }>(
      "task.pause",
      { cwd: join(worktree, "src"), handover },
      "agent",
    );
    expect(paused).toMatchObject({ id, status: "paused" });
    expect(f.engine.store.handovers.latest(id)?.by).toBe("claude-1");
    expect(f.engine.store.sessions.get(started.sessionId)?.endReason).toBe("paused");
    await rejects(f.call("task.start", { id }), "conflict", "Task is paused. Use continue.");

    const brief = await f.call<Brief>("task.continue", { id }, "agent");
    expect(task(id).status).toBe("active");
    expect(brief.handover?.id).toBe(paused.handoverId);
    expect(brief.handover?.body).toEqual(handover);
    expect(brief.handover?.by).toBe("claude-1");
    expect(brief.handover?.git).toEqual({
      branch: "fctry/b-1-retry-on-timeout",
      head: gitIn(worktree, "rev-parse", "HEAD"),
      dirty: true,
    });
    expect(f.engine.store.handovers.latest(id)?.consumedAt).not.toBeNull();
    expect(brief.next.startsWith(NO_HANDOVER_NEXT)).toBe(false);
  });

  it("finds the task through a symlinked path to its worktree", async () => {
    const id = await buildTask();
    const worktree = (await f.call<Brief>("task.start", { id }, "agent")).task.worktree?.path ?? "";
    const link = join(f.root, "linked");
    symlinkSync(f.root, link);
    const viaLink = join(link, "demo-worktrees", id);
    expect(viaLink).not.toBe(worktree);
    const paused = await f.call<{ id: string }>("task.pause", { cwd: viaLink, handover }, "agent");
    expect(paused.id).toBe(id);
  });

  it("continues an active task without a handover", async () => {
    const id = await buildTask();
    await f.call("task.start", { id }, "agent");
    const brief = await f.call<Brief>("task.continue", { id }, "agent");
    expect(brief.handover).toBeNull();
    expect(brief.next.startsWith(`${NO_HANDOVER_NEXT} `)).toBe(true);
  });

  it("refuses an unknown directory and a task that is not active", async () => {
    const id = await buildTask();
    await rejects(
      f.call("task.pause", { cwd: f.root, handover }),
      "not_found",
      "No task for this directory. Pass the task id.",
    );
    await f.call("task.pause", { id, handover });
    await rejects(f.call("task.pause", { id, handover }), "conflict");
  });

  it("refuses continue and start for escalated, done and cancelled tasks", async () => {
    const id = await buildTask();
    f.engine.store.tasks.update(id, { status: "needs_human", needs_human_reason: "Gate is red." });
    const escalated = "Task needs a human: Gate is red. It is resolved on its detail page.";
    await rejects(f.call("task.continue", { id }), "conflict", escalated);
    await rejects(f.call("task.start", { id }, "agent"), "conflict", escalated);
    expect(f.engine.store.sessions.listByTask(id)).toEqual([]);
    await rejects(
      f.call("task.pause", { id, handover }),
      "conflict",
      "Task is waiting for a human. Only an active task can be paused.",
    );
    f.engine.store.tasks.update(id, { status: "done" });
    await rejects(f.call("task.continue", { id }), "conflict", "Task is done.");
    await rejects(f.call("task.start", { id }), "conflict", "Task is done.");
    f.engine.store.tasks.update(id, { status: "cancelled" });
    await rejects(f.call("task.start", { id }), "conflict", "Task is cancelled.");
    await rejects(f.call("task.cancel", { id }), "conflict");
  });
});

describe("spec", () => {
  it("refuses a change of frozen criteria unless a human gives the reason", async () => {
    const id = await buildTask();
    await f.call("spec.freeze", { id });
    const changed = SPEC.replace("exits 0", "exits 1");
    await rejects(
      f.call("spec.set", { id, markdown: changed }),
      "conflict",
      "Proof criteria are frozen",
    );
    await rejects(
      f.call("spec.set", { id, markdown: changed, criteriaChanged: "wrong exit" }, "agent"),
      "forbidden_actor",
    );
    const before = task(id).spec_frozen_hash;
    await f.call("spec.set", { id, markdown: changed, criteriaChanged: "wrong exit" });
    expect(task(id).spec_frozen_hash).not.toBe(before);
    expect(
      f.engine.store.events.listByTask(id).some((e) => e.type === "spec.criteria_changed"),
    ).toBe(true);
    // Text outside the criteria may change freely, once the task left the human stage.
    f.moveTo(id, "building");
    await f.call("spec.set", { id, markdown: changed.replace("Demo", "Demo two") }, "agent");
  });

  it("keeps frozen proofs required when an edit invalidates the rest of the spec", async () => {
    const id = await buildTask();
    await f.call("task.start", { id }, "agent");
    await rejects(
      f.call("spec.set", { id, markdown: SPEC.replace("Demo", "") }, "agent"),
      "conflict",
    );
    expect(task(id).spec_md).toBe(SPEC);
  });

  it("refuses an agent's spec while the task waits for a human", async () => {
    const id = await buildTask();
    await rejects(
      f.call("spec.set", { id, markdown: SPEC.replace("Demo", "x") }, "agent"),
      "forbidden_actor",
      `${id} waits for a human in Ready; only a human changes its spec there.`,
    );
    expect(task(id).spec_md).toBe(SPEC);
    await f.call("spec.set", { id, markdown: SPEC.replace("Demo", "x") }, "ui");
  });

  it("refuses a spec edit made on a stale hash", async () => {
    const id = await buildTask();
    const loaded = await f.call<SpecView>("spec.get", { id });
    expect(loaded.hash).toMatch(/^[0-9a-f]{64}$/);
    await f.call(
      "spec.set",
      { id, markdown: `${SPEC}\nAgent edit\n`, baseHash: loaded.hash },
      "ui",
    );
    await rejects(
      f.call("spec.set", { id, markdown: `${SPEC}\nHuman edit\n`, baseHash: loaded.hash }, "ui"),
      "conflict",
      "The spec changed since it was loaded. Reload it and apply your edit again.",
    );
    expect(task(id).spec_md).toBe(`${SPEC}\nAgent edit\n`);
  });

  it("freezes a valid spec on a transition guarded by spec.frozen", async () => {
    const id = await buildTask();
    expect(task(id).spec_frozen_hash).toBeNull();
    await f.call("task.advance", { id }, "ui");
    expect(task(id)).toMatchObject({ stage: "building" });
    expect(task(id).spec_frozen_hash).not.toBeNull();
  });
});

describe("open questions", () => {
  it.each(["core/refine", "core/build", "core/fix"])("%s question round trip", async (process) => {
    await addProject();
    const { id } = await f.call<{ id: string }>("task.create", {
      project: "demo",
      process,
      ...(process === "core/build" ? { spec: SPEC } : {}),
      title: "Retry",
    });
    await f.call("task.start", { id }, "agent");
    const before = detail(await f.call("task.get", { id }));
    expect(before.hasDecisions).toBeUndefined();
    const asked = await f.call<Decision>(
      "decision.ask",
      { id, question: "Retry how often?", recommended: "Three times, like the client" },
      "agent",
    );
    expect(asked).toMatchObject({ answer: null, recommended: "Three times, like the client" });
    const rows = dashboardSchema.parse(await f.call("dashboard.get", {})).needsYou;
    expect(rows.map((row) => [row.taskId, row.source, row.reason])).toEqual([
      [id, "awaiting_human", "1 question waits for your answer"],
    ]);
    const shown = detail(await f.call("task.get", { id }));
    expect(shown.hasDecisions).toBe(true);
    expect(shown.process.detailTabs).toEqual(before.process.detailTabs);
    expect(shown.attention).toEqual({
      source: "awaiting_human",
      reason: "1 question waits for your answer",
      tab: "decisions",
    });
    expect(shown.humanNext).toBe("Needs you: 1 question waits for your answer.");
    const card = boardSchema
      .parse(await f.call("board.get", { area: shown.area, process }))
      .columns.flatMap((column) => column.cards)
      .find((candidate) => candidate.id === id);
    expect(card?.attention).toEqual({
      source: "awaiting_human",
      reason: "1 question waits for your answer",
    });
    expect(card?.decisions).toEqual(
      process === "core/refine" ? { decisions: 0, terms: 0, adrs: 0 } : null,
    );

    const since = f.engine.store.events.latestId();
    const waiting = f.engine.invoke(
      "task.wait",
      { id, sinceEvent: since, timeoutMs: 5000 },
      "agent",
    );
    await rejects(
      f.call("decision.answer", { id, decisionId: asked.id, answer: "Twice" }, "agent"),
      "forbidden_actor",
    );
    await f.call("decision.answer", { id, decisionId: asked.id, answer: "Twice" }, "ui");
    expect(await waiting).toMatchObject({
      events: [{ type: "decision.answered", data: { decisionId: asked.id } }],
    });
    const [answered] = await f.call<Decision[]>("decision.list", { id }, "agent");
    expect(answered).toMatchObject({ answer: "Twice", question: "Retry how often?" });
    expect(detail(await f.call("task.get", { id }))).toMatchObject({
      hasDecisions: true,
      attention: null,
      stage: before.stage,
    });
    await rejects(
      f.call("decision.answer", { id, decisionId: asked.id, answer: "Again" }, "ui"),
      "conflict",
    );
  });

  it("keeps a plugin task's answers available after it closes and the latest events roll off", async () => {
    await addProject();
    f.engine.processes.add("example", {
      ...f.engine.processes.effective("demo", "core/build"),
      id: "brief",
      idPrefix: "Z",
      detailTabs: ["ticket"],
    });
    const { id } = await f.call<{ id: string }>("task.create", {
      project: "demo",
      process: "example/brief",
      title: "Retry",
    });
    const asked = await f.call<Decision>("decision.ask", { id, question: "Retry?" }, "agent");
    expect(detail(await f.call("task.get", { id }))).toMatchObject({
      hasDecisions: true,
      attention: { tab: "decisions" },
      process: { detailTabs: ["ticket"] },
    });
    await f.call("decision.answer", { id, decisionId: asked.id, answer: "Yes." }, "ui");
    for (let i = 0; i < TASK_GET_EVENTS; i++) await f.call("task.note", { id, text: "Progress" });
    await f.call("task.cancel", { id });
    const closed = detail(await f.call("task.get", { id }));
    expect(closed.events.some((event) => event.type.startsWith("decision."))).toBe(false);
    expect(closed.hasDecisions).toBe(true);
    expect(closed.attention).toBeNull();
    expect(closed.process.detailTabs).toEqual(["ticket"]);
    expect(await f.call("decision.list", { id }, "agent")).toMatchObject([
      { id: asked.id, answer: "Yes." },
    ]);
  });
});

describe("reviews", () => {
  it("names the next step for a worker, an unknown and a stale session", async () => {
    const id = await buildTask();
    const worker = await f.call<Brief>("task.start", { id }, "agent");
    f.moveTo(id, "reviewing");
    const submit = (sessionId: string) =>
      f.call(
        "review.submit",
        { id, sessionId, verdict: "changes-requested", findings: [finding] },
        "agent",
      );
    await rejects(
      submit(worker.sessionId),
      "forbidden_actor",
      `The author does not review its own work: session ${worker.sessionId} is a worker session.`,
    );
    await rejects(
      submit("x"),
      "conflict",
      "Session x is unknown or has ended. Start a reviewer session with task_start role reviewer and submit with its sessionId.",
    );
    const early = await f.call<Brief>("task.start", { id, role: "reviewer" }, "agent");
    f.moveTo(id, "building");
    f.moveTo(id, "reviewing");
    await rejects(
      submit(early.sessionId),
      "conflict",
      `Session ${early.sessionId} started before the task entered Reviewing again. Start a new reviewer session with task_start role reviewer.`,
    );
  });

  it("asks for help on the second request for changes by default", async () => {
    const id = await buildTask();
    await f.call("task.start", { id }, "agent");
    for (const round of [1, 2]) {
      const sessionId = await reviewerSession(id);
      const board = boardSchema.parse(await f.call("board.get", { area: "build" }));
      const card = board.columns.flatMap((column) => column.cards).find((row) => row.id === id);
      expect(card?.maxFixRounds).toBe(1);
      expect(detail(await f.call("task.get", { id })).reviewRound).toBe(round);
      if (round === 1) expect(card?.review).toBeNull();
      else expect(card?.review).toMatchObject({ round, maxRounds: 2 });
      await f.call(
        "review.submit",
        { id, sessionId, verdict: "changes-requested", findings: [finding] },
        "agent",
      );
      expect(task(id).status).toBe(round === 1 ? "active" : "needs_human");
    }
  });

  it("inherits changes to the review limit until overridden, and resumes on reset", async () => {
    await f.call("settings.set", { reviewRounds: 4 });
    const id = await buildTask();
    const review = () => f.call("review.get", { id });
    expect(await review()).toMatchObject({ maxRounds: 4 });
    await f.call("settings.set", { reviewRounds: 3 });
    expect(await review()).toMatchObject({ maxRounds: 3 });
    await f.call("project.update", { id: "demo", settings: { reviewRounds: 1 } });
    await f.call("project.update", { id: "demo", settings: { autoLaunch: { worker: true } } });
    await f.call("settings.set", { reviewRounds: 5 });
    expect(await review()).toMatchObject({ maxRounds: 1 });
    const brief = await f.call<Brief>("task.start", { id }, "agent");
    expect(brief.limits).toMatchObject({ maxFixRounds: 0, fixRoundsLeft: 0, maxRedRounds: 3 });
    const sessionId = await reviewerSession(id);
    await f.call(
      "review.submit",
      { id, sessionId, verdict: "changes-requested", findings: [finding] },
      "agent",
    );
    expect(task(id)).toMatchObject({
      status: "needs_human",
      needs_human_reason: "Review still requests changes after 1 review round",
    });
    await f.call("project.update", { id: "demo", settings: { reviewRounds: null } });
    expect(await review()).toMatchObject({ maxRounds: 5 });
    expect(detail(await f.call("task.get", { id })).process.limits.maxFixRounds).toBe(4);
  });

  it("rejects nonpositive and fractional review limits in both settings", async () => {
    await addProject();
    for (const reviewRounds of [0, -1, 1.5]) {
      await rejects(f.call("settings.set", { reviewRounds }), "invalid_input");
      await rejects(
        f.call("project.update", { id: "demo", settings: { reviewRounds } }),
        "invalid_input",
      );
    }
  });

  it("sends two changes-requested rounds back to building and escalates on the third", async () => {
    const id = await buildTask();
    await f.call("project.update", { id: "demo", settings: { reviewRounds: 3 } });
    await f.call("task.start", { id }, "agent");
    for (const round of [1, 2]) {
      const sessionId = await reviewerSession(id);
      const review = await f.call<Review>(
        "review.submit",
        { id, sessionId, verdict: "changes-requested", findings: [finding] },
        "agent",
      );
      expect(review.round).toBe(round);
      expect(review.findings[0]?.id).toBe(`R${String(round)}-F1`);
      expect(task(id)).toMatchObject({ stage: "building", status: "active", fix_rounds: round });
      // While fixing, the round shown is the latest review's; back in review it is the next one.
      expect(detail(await f.call("task.get", { id })).reviewRound).toBe(round);
    }
    const sessionId = await reviewerSession(id);
    await f.call(
      "review.submit",
      { id, sessionId, verdict: "changes-requested", findings: [finding] },
      "agent",
    );
    expect(task(id)).toMatchObject({
      stage: "reviewing",
      status: "needs_human",
      needs_human_reason: "Review still requests changes after 3 review rounds",
    });
    expect(detail(await f.call("task.get", { id })).reviewRound).toBe(3);

    // Send back to build: the brief names the round whose findings are open, not fix_rounds.
    await f.call("task.resolve", { id, action: "retry", note: "Try the cache" });
    expect(task(id).fix_rounds).toBe(1);
    const brief = await f.call<Brief>("task.continue", { id }, "agent");
    expect(brief.next).toContain("Fix the findings of review round 3");
  });

  it("shows round 1 for a pull request review in triage and the pull request on its card", async () => {
    await addProject();
    const pr = {
      number: 7,
      url: "https://x/7",
      title: "Add cache",
      author: "ann",
      headRef: "main",
      baseRef: "main",
    };
    const { id } = await f.call<{ id: string }>("task.create", {
      project: "demo",
      kind: "review",
      title: "Review #7",
      input: { pr },
    });
    const awaiting = await f.call<Brief>(
      "task.start",
      { id, agent: { label: "rev", harness: "claude" } },
      "agent",
    );
    expect(awaiting.role).toBe("reviewer");
    expect(detail(await f.call("task.get", { id })).reviewRound).toBe(1);
    await f.call(
      "review.submit",
      { id, sessionId: awaiting.sessionId, verdict: "changes-requested", findings: [finding] },
      "agent",
    );
    expect(task(id).stage).toBe("triage");
    const shown = detail(await f.call("task.get", { id }));
    expect(shown.reviewRound).toBe(1);
    expect(shown.humanNext).toBe("Findings are ready to triage");
    const card = boardSchema
      .parse(await f.call("board.get", { area: "review" }))
      .columns.flatMap((column) => column.cards)
      .find((candidate) => candidate.id === id);
    expect(card?.review?.round).toBe(1);
    expect(card?.reviewPr).toEqual({
      number: 7,
      url: "https://x/7",
      title: "Add cache",
      author: "ann",
    });
  });

  it("advances an approval to pr once every major finding is resolved, then merges", async () => {
    const id = await buildTask();
    const worktree = (await f.call<Brief>("task.start", { id }, "agent")).task.worktree?.path ?? "";
    let sessionId = await reviewerSession(id);
    await f.call(
      "review.submit",
      { id, sessionId, verdict: "changes-requested", findings: [finding] },
      "agent",
    );
    sessionId = await reviewerSession(id);
    await f.call("review.submit", { id, sessionId, verdict: "approve", findings: [] }, "agent");
    expect(task(id).stage).toBe("reviewing");
    const card = async () =>
      boardSchema
        .parse(await f.call("board.get", { area: "build" }))
        .columns.flatMap((column) => column.cards)
        .find((candidate) => candidate.id === id);
    expect((await card())?.review?.round).toBe(2);
    expect(taskDetailSchema.parse(await f.call("task.get", { id })).reviewRound).toBe(2);
    // Answering the open major lets the standing approval through, without a second review.
    await f.call("review.resolve", { id, finding: "R1-F1", resolution: "fixed" }, "agent");
    expect(task(id).stage).toBe("pr");
    const before = await f.call<{ worktree: boolean; removed?: boolean }>("diff.files", { id });
    expect(before).toMatchObject({ worktree: true, removed: false });

    await f.call("feedback.add", { id, items: [{ source: "github", body: "Rename x" }] }, "agent");
    expect(task(id)).toMatchObject({ stage: "building", fix_rounds: 0, red_rounds: 0 });

    f.moveTo(id, "pr");
    const after = await f.call<Task>(
      "pr.set",
      { id, number: 4, url: "https://x/4", state: "merged" },
      "agent",
    );
    expect(after).toMatchObject({ stage: "merged", status: "done" });
    expect(after.finished_at).not.toBeNull();
    expect(existsSync(worktree)).toBe(false);
    expect(gitIn(f.repo, "branch", "--list", "fctry/b-1-retry-on-timeout")).not.toBe("");
    expect(await f.call("diff.files", { id })).toMatchObject({ worktree: false, removed: true });
    const dashboard = dashboardSchema.parse(await f.call("dashboard.get", {}));
    expect(dashboard.lastDays.merged).toBe(1);
  });
});

describe("task.resolve", () => {
  async function escalated(): Promise<string> {
    const id = await buildTask();
    await f.call("task.start", { id }, "agent");
    f.moveTo(id, "reviewing");
    f.engine.store.tasks.update(id, {
      status: "needs_human",
      needs_human_reason: "stuck",
      red_rounds: 2,
    });
    return id;
  }

  it("retry returns to the agent stage with one fix round left and stores the note", async () => {
    const id = await escalated();
    await f.call("settings.set", { reviewRounds: 3 });
    await f.call("task.resolve", { id, action: "retry", note: "Use the cache" });
    expect(task(id)).toMatchObject({
      status: "active",
      stage: "building",
      red_rounds: 0,
      fix_rounds: 1,
      needs_human_reason: null,
    });
    expect(f.engine.store.feedback.listByTask(id)).toMatchObject([
      { source: "human", body: "Use the cache" },
    ]);
  });

  it("override advances past the guards", async () => {
    const id = await escalated();
    await f.call("task.resolve", { id, action: "override", note: "Reviewed by hand" });
    expect(task(id)).toMatchObject({ status: "active", stage: "pr" });
    const moved = f.engine.store.events
      .listByTask(id)
      .filter((e) => e.type === "task.stage_changed")
      .at(-1);
    expect(moved?.data).toEqual({ from: "reviewing", to: "pr", forced: true });
  });

  it("cancel cancels the task and removes its clean worktree", async () => {
    const id = await escalated();
    const path = task(id).worktree_path ?? "";
    await f.call("task.resolve", { id, action: "cancel" });
    expect(task(id).status).toBe("cancelled");
    expect(existsSync(path)).toBe(false);
  });

  it("keeps a dirty worktree on cancel and says so in a note", async () => {
    const id = await buildTask();
    const path = (await f.call<Brief>("task.start", { id }, "agent")).task.worktree?.path ?? "";
    writeFileSync(join(path, "wip.txt"), "wip");
    await f.call("task.cancel", { id });
    expect(lstatSync(path).isDirectory()).toBe(true);
    const note = f.engine.store.events.listByTask(id).find((e) => e.type === "task.note");
    expect(note?.data).toMatchObject({
      text: expect.stringContaining(`The worktree ${path} was kept`) as unknown,
    });
  });

  it("is refused when the task does not need a human, and for an agent", async () => {
    const id = await buildTask();
    await rejects(
      f.call("task.resolve", { id, action: "retry" }),
      "conflict",
      "Task does not need a human.",
    );
    await rejects(f.call("task.resolve", { id, action: "retry" }, "agent"), "forbidden_actor");
  });
});

describe("refine", () => {
  it("approving a spec creates the build task with the same spec", async () => {
    await addProject();
    const ticket = { source: "manual", title: "Retry", body: "Retry on timeout" };
    const { id } = await f.call<{ id: string }>("task.create", {
      project: "demo",
      kind: "refine",
      title: "Retry",
      ticket,
    });
    const brief = await f.call<Brief>("task.start", { id }, "agent");
    expect(brief.task.stage).toBe("grilling");
    expect(brief.task.worktree).toBeNull();
    await f.call("spec.set", { id, markdown: SPEC }, "agent");
    await f.call("task.advance", { id }, "agent");
    expect(task(id).stage).toBe("spec");
    await rejects(f.call("task.advance", { id, to: "approved" }, "agent"), "guard_failed");
    await f.call("task.advance", { id }, "ui");
    expect(task(id)).toMatchObject({ stage: "approved", status: "done" });
    const [build] = f.engine.store.tasks.list({ parentTaskId: id });
    expect(build).toMatchObject({
      id: "B-1",
      process_id: "core/build",
      stage: "ready",
      title: "Retry",
      ticket,
      spec_md: SPEC,
    });
    // The approved criteria are frozen at once, before anyone starts the build task.
    expect(build?.spec_frozen_hash).not.toBeNull();
    await rejects(
      f.call("spec.set", { id: "B-1", markdown: SPEC.replace("Demo", "x") }, "agent"),
      "forbidden_actor",
    );
    const built = detail(await f.call("task.get", { id: "B-1" }));
    expect(built.parent).toEqual({ id, title: "Retry", area: "refine" });
    expect(detail(await f.call("task.get", { id })).children).toEqual([
      { id: "B-1", title: "Retry", area: "build" },
    ]);
    // An approved spec is finished but not merged.
    const dashboard = dashboardSchema.parse(await f.call("dashboard.get", {}));
    expect(dashboard.lastDays.merged).toBe(0);
  });

  it("says on the card and the detail that a spec waits for approval", async () => {
    await addProject();
    const { id } = await f.call<{ id: string }>("task.create", {
      project: "demo",
      kind: "refine",
      title: "Retry",
    });
    await f.call("task.start", { id }, "agent");
    await f.call("spec.set", { id, markdown: SPEC }, "agent");
    await f.call("task.advance", { id }, "agent");
    const card = boardSchema
      .parse(await f.call("board.get", { area: "refine" }))
      .columns.flatMap((column) => column.cards)
      .find((candidate) => candidate.id === id);
    expect(card?.attention).toEqual({
      source: "awaiting_human",
      reason: "Spec is ready for your approval",
    });
    expect(detail(await f.call("task.get", { id })).attention).toEqual({
      source: "awaiting_human",
      reason: "Spec is ready for your approval",
      tab: "spec",
    });
  });
});

describe("task.override", () => {
  it("only lets humans skip stages and guards, and records the decision without passing checks", async () => {
    const id = await buildTask();
    const jump = { id, stage: "reviewing", note: "Inspect before building" };
    for (const actor of ["agent", "system", "plugin:demo"] as const) {
      await rejects(f.call("task.override", jump, actor), "forbidden_actor");
    }
    for (const input of [
      { id },
      { id, status: "unknown" },
      { id, stage: "approved" },
      { id, stage: "building", status: "done" },
      { id, stage: "merged", status: "active" },
    ]) {
      await rejects(f.call("task.override", input), "invalid_input");
    }
    expect(task(id)).toMatchObject({ stage: "ready", status: "active" });
    await f.call("task.override", jump, "ui");
    expect(task(id)).toMatchObject({
      stage: "reviewing",
      status: "active",
      spec_frozen_hash: null,
    });
    expect(f.engine.store.events.listByTask(id)).toContainEqual(
      expect.objectContaining({
        actor: "ui",
        type: "task.overridden",
        data: {
          fromStage: "ready",
          fromStatus: "active",
          stage: "reviewing",
          status: "active",
          mode: "move",
          note: jump.note,
        },
      }),
    );
    await rejects(f.call("task.advance", { id, to: "pr" }, "agent"), "guard_failed");
    await f.call("task.override", { id, stage: "pr" });
    expect(task(id).stage).toBe("pr");
  });

  it("moves paused, escalated, cancelled and finished tasks without retaining stale state", async () => {
    const id = await buildTask();
    const started = await f.call<Brief>("task.start", { id }, "agent");
    await f.call("task.override", {
      id,
      status: "paused",
      note: "Schedule changed",
      handover: "Wait for QA",
    });
    expect(task(id)).toMatchObject({ stage: "building", status: "paused" });
    expect(f.engine.store.sessions.listOpen(id)).toEqual([]);
    expect(f.engine.store.handovers.latest(id)?.body.summary).toBe("Wait for QA");
    await f.call("task.override", { id, status: "needs_human", note: "Check scope" });
    expect(task(id)).toMatchObject({ status: "needs_human", needs_human_reason: "Check scope" });
    await f.call("task.override", { id, stage: "ready" });
    expect(task(id)).toMatchObject({ stage: "ready", status: "active", needs_human_reason: null });
    await f.call("task.override", { id, status: "cancelled" });
    expect(task(id).status).toBe("cancelled");
    expect(existsSync(started.task.worktree?.path ?? "")).toBe(false);
    await f.call("task.override", { id, status: "done" });
    expect(task(id)).toMatchObject({ stage: "merged", status: "done", pr: null });
    expect(task(id).finished_at).toBeTypeOf("string");
    await f.call("task.override", { id, status: "active" });
    expect(task(id)).toMatchObject({ stage: "ready", status: "active", finished_at: null });
    await f.call("task.override", { id, stage: "merged" });
    await f.call("task.override", {
      id,
      stage: "reviewing",
      status: "paused",
      note: "Private audit reason",
    });
    expect(f.engine.store.handovers.latest(id)?.body.summary).toBe("Paused manually in Reviewing.");
    expect(task(id)).toMatchObject({ stage: "reviewing", status: "paused", finished_at: null });
  });

  it("delivers only the handover after releasing a hold in place", async () => {
    const id = await buildTask();
    await f.call("task.override", {
      id,
      stage: "building",
      status: "paused",
      note: "Audit only",
      handover: "Run QA",
    });
    await f.call("task.override", { id, status: "active" });
    await f.call("task.override", { id, status: "active", mode: "continue" });
    const brief = await f.call<Brief>("task.start", { id }, "agent");
    expect(brief.handover?.body.summary).toBe("Run QA");
    expect((await f.call<Brief>("task.start", { id }, "agent")).handover).toBeNull();
  });

  it("rejects stale move dialogs and incompatible options without changing the task", async () => {
    const id = await buildTask();
    const expected = { stage: "ready", status: "active", automationHeld: false };
    await f.call("task.override", { id, stage: "ready", expected });
    await rejects(f.call("task.override", { id, status: "cancelled", expected }), "conflict");
    await rejects(
      f.call("task.override", { id, status: "cancelled", mode: "continue" }),
      "invalid_input",
    );
    await rejects(f.call("task.override", { id, stage: "pr", handover: "Wait" }), "invalid_input");
    expect(task(id)).toMatchObject({ stage: "ready", status: "active", automation_held: true });
    await f.call("task.start", { id }, "agent");
    expect(task(id)).toMatchObject({ stage: "building", automation_held: false });
  });

  it("creates the build only once when an approved refine task is moved back and reapproved", async () => {
    await addProject();
    const { id } = await f.call<Task>("task.create", {
      project: "demo",
      kind: "refine",
      title: "Reconsider",
      spec: SPEC,
    });
    await f.call("task.override", { id, stage: "approved" });
    expect(f.engine.store.tasks.list({ parentTaskId: id })).toEqual([]);
    const finished = task(id).finished_at;
    await f.call("task.override", { id, stage: "approved", mode: "continue" });
    expect(task(id).finished_at).toBe(finished);
    const children = f.engine.store.tasks.list({ parentTaskId: id });
    expect(children).toMatchObject([{ kind: "build", stage: "ready" }]);
    await f.call("task.override", { id, stage: "spec" });
    await f.call("task.advance", { id, to: "approved" });
    expect(f.engine.store.tasks.list({ parentTaskId: id })).toEqual(children);
  });
});

describe("task.reopen", () => {
  it("starts a fresh review cycle even after two rounds of changes", async () => {
    const id = await buildTask();
    await f.call("task.start", { id }, "agent");
    const requestChanges = async () => {
      const sessionId = await reviewerSession(id);
      await f.call(
        "review.submit",
        { id, sessionId, verdict: "changes-requested", findings: [finding] },
        "agent",
      );
    };
    await requestChanges();
    await requestChanges();
    await f.call("task.cancel", { id });
    await f.call("task.reopen", { id });
    expect(detail(await f.call("task.get", { id })).reviewRound).toBe(1);
    await f.call("task.start", { id }, "agent");
    await requestChanges();
    expect(task(id)).toMatchObject({ stage: "building", status: "active", fix_rounds: 1 });
    expect(detail(await f.call("task.get", { id })).reviewRound).toBe(1);
  });

  it("reopens a cancelled task in its first stage and adds its worktree again on start", async () => {
    const id = await buildTask();
    const started = await f.call<Brief>("task.start", { id }, "agent");
    const worktree = started.task.worktree?.path ?? "";
    f.engine.store.tasks.update(id, { red_rounds: 2, fix_rounds: 1 });
    await f.call("task.cancel", { id });
    expect(existsSync(worktree)).toBe(false);
    await rejects(f.call("task.reopen", { id }, "agent"), "forbidden_actor");
    const reopened = await f.call<Task>("task.reopen", { id }, "ui");
    expect(reopened).toMatchObject({
      status: "active",
      stage: "ready",
      red_rounds: 0,
      fix_rounds: 0,
      finished_at: null,
    });
    const types = f.engine.store.events.listByTask(id).map((event) => event.type);
    expect(types.slice(-3)).toEqual(["task.stage_changed", "task.reopened", "task.status_changed"]);
    await rejects(
      f.call("task.reopen", { id }, "ui"),
      "conflict",
      "Task is active. Only a cancelled task can be reopened.",
    );
    const again = await f.call<Brief>("task.start", { id }, "agent");
    expect(again.task.worktree?.path).toBe(worktree);
    expect(existsSync(worktree)).toBe(true);
    expect(gitIn(worktree, "rev-parse", "--abbrev-ref", "HEAD")).toBe(
      started.task.worktree?.branch,
    );
  });
});

describe("task.update", () => {
  function updates(id: string) {
    return f.engine.store.events
      .listByTask(id)
      .filter((event) => event.type === "task.updated")
      .map((event) => [event.actor, event.data]);
  }

  const BASE_IS_HUMANS =
    "fctry measures a task's change against the default branch (a pull request's base for a review); only a human sets another base ref, with fctry task update.";

  it("records the worktree fctry creates and refuses an agent that moves it", async () => {
    const id = await buildTask();
    const brief = await f.call<Brief>("task.start", { id }, "agent");
    const worktree = brief.task.worktree?.path ?? "";
    const branch = brief.task.worktree?.branch ?? "";
    expect(updates(id)).toEqual([
      [
        "agent",
        {
          fields: ["worktree.path", "worktree.branch", "worktree.baseRef"],
          worktree: [
            { field: "path", from: null, to: worktree },
            { field: "branch", from: null, to: branch },
            { field: "baseRef", from: null, to: "main" },
          ],
          via: "created",
        },
      ],
    ]);
    const recorded = `${id} has its worktree recorded; only a human changes its path, branch or base ref, with fctry task update.`;
    for (const change of [{ path: f.root }, { branch: "other" }]) {
      await rejects(
        f.call("task.update", { id, worktree: change }, "agent"),
        "forbidden_actor",
        recorded,
      );
    }
    // The audit's bypass: an empty diff against HEAD would skip every check limited by files.
    await rejects(
      f.call("task.update", { id, worktree: { baseRef: "HEAD" } }, "agent"),
      "forbidden_actor",
      BASE_IS_HUMANS,
    );
    expect(task(id)).toMatchObject({ worktree_path: worktree, branch, base_ref: "main" });
    // Repeating the recorded values changes nothing and is no move.
    await f.call("task.update", { id, worktree: { branch } }, "agent");
    expect(updates(id)).toHaveLength(1);

    await f.call("task.update", { id, worktree: { baseRef: "origin/main" } }, "cli");
    expect(updates(id).at(-1)).toEqual([
      "cli",
      {
        fields: ["worktree.baseRef"],
        worktree: [{ field: "baseRef", from: "main", to: "origin/main" }],
        via: "update",
      },
    ]);
    expect(task(id).base_ref).toBe("origin/main");
  });

  it("lets an agent register the worktree it made itself while none is recorded", async () => {
    const project = await addProject();
    f.engine.store.projects.update(project.id, {
      settings: { ...project.settings, worktrees: false },
    });
    const { id } = await f.call<{ id: string }>("task.create", {
      project: "demo",
      kind: "build",
      title: "Own worktree",
      spec: SPEC,
    });
    await f.call("task.start", { id }, "agent");
    expect(task(id).worktree_path).toBeNull();
    await rejects(
      f.call(
        "task.update",
        { id, worktree: { path: join(f.root, "own"), branch: "own", baseRef: "HEAD" } },
        "agent",
      ),
      "forbidden_actor",
      BASE_IS_HUMANS,
    );
    expect(task(id).worktree_path).toBeNull();
    const own = { path: join(f.root, "own"), branch: "own" };
    await f.call("task.update", { id, worktree: own }, "agent");
    // fctry records the base itself: the default branch, as the fixture has no origin.
    expect(updates(id)).toEqual([
      [
        "agent",
        {
          fields: ["worktree.path", "worktree.branch", "worktree.baseRef"],
          worktree: [
            { field: "path", from: null, to: own.path },
            { field: "branch", from: null, to: "own" },
            { field: "baseRef", from: null, to: "main" },
          ],
          via: "update",
        },
      ],
    ]);
    await f.call("task.update", { id, worktree: { baseRef: "release" } }, "ui");
    expect(task(id).base_ref).toBe("release");
  });

  it("records a change of title and priority", async () => {
    const id = await buildTask();
    await f.call("task.update", { id, title: "Retry twice", priority: 1 }, "agent");
    expect(updates(id)).toEqual([
      ["agent", { fields: ["title", "priority"], worktree: [], via: "update" }],
    ]);
    await f.call("task.update", { id, title: "Retry twice" }, "agent");
    expect(updates(id)).toHaveLength(1);
  });

  it("records the head and base of a pull request review's worktree itself", async () => {
    await addProject();
    const pr = {
      number: 7,
      url: "https://x/7",
      title: "Add cache",
      author: "ann",
      headRef: "feature/cache",
      baseRef: "main",
    };
    const { id } = await f.call<{ id: string }>("task.create", {
      project: "demo",
      kind: "review",
      title: "Review #7",
      input: { pr },
    });
    await f.call("task.start", { id }, "agent");
    // The fixture repository has no origin, so the base is the local branch.
    expect(task(id)).toMatchObject({ branch: "feature/cache", base_ref: "main" });
    await rejects(
      f.call("task.update", { id, worktree: { baseRef: "HEAD" } }, "agent"),
      "forbidden_actor",
    );
  });
});

describe("expensive answers", () => {
  it("lists summaries without spec and ticket body, the newest ones with a limit", async () => {
    await addProject();
    const ticket = { source: "manual", title: "Retry", body: "A long body" };
    await f.call("task.create", {
      project: "demo",
      kind: "build",
      title: "One",
      ticket,
      spec: SPEC,
    });
    await f.call("task.create", { project: "demo", kind: "build", title: "Two", spec: SPEC });
    const all = await f.call<TaskSummary[]>("task.list", { project: "demo" });
    expect(all.map((row) => row.id)).toEqual(["B-1", "B-2"]);
    expect(all[0]).toMatchObject({
      stageDriver: "human",
      stageTitle: "Ready",
      agentRole: "worker",
      agentRuntime: null,
    });
    await f.call("project.update", {
      id: "demo",
      settings: {
        agents: { "core/build": { runtime: { worker: { kind: "pi", command: "pi --mode rpc" } } } },
      },
    });
    const [launch] = await f.call<TaskSummary[]>("task.list", { project: "demo" });
    expect(launch?.agentRuntime).toBe("pi");
    expect(all[0]).not.toHaveProperty("spec_md");
    expect(all[0]?.ticket).toEqual({ source: "manual", title: "Retry" });
    const newest = await f.call<TaskSummary[]>("task.list", { project: "demo", limit: 1 });
    expect(newest.map((row) => row.id)).toEqual(["B-2"]);
  });

  it("caps the events of task.get and pages the older ones with task.events", async () => {
    const id = await buildTask();
    for (let index = 0; index < 34; index += 1) {
      await f.call("task.note", { id, text: `note ${String(index)}` });
    }
    const shown = detail(await f.call("task.get", { id }));
    expect(shown.eventCount).toBe(35);
    expect(shown.events).toHaveLength(30);
    expect(shown.events[0]?.data).toEqual({ text: "note 33" });
    const oldest = shown.events.at(-1)?.id ?? 0;
    const page = await f.call<{ events: { type: string }[]; hasMore: boolean }>("task.events", {
      id,
      before: oldest,
      limit: 4,
    });
    expect(page.events).toHaveLength(4);
    expect(page.hasMore).toBe(true);
    const last = await f.call<{ events: { type: string }[]; hasMore: boolean }>("task.events", {
      id,
      before: oldest,
    });
    expect(last.events.map((event) => event.type).at(-1)).toBe("task.created");
    expect(last.hasMore).toBe(false);
  });
});

describe("brief", () => {
  it("keeps local checks across settings updates until explicitly reset", async () => {
    const id = await buildTask();
    const gate = { schema: 1, checks: [{ id: "test", run: "make test" }] };
    const update = { id: "demo", settings: { gate } };
    await rejects(f.call("project.update", update, "agent"), "forbidden_actor");
    await rejects(f.call("settings.set", { projectDefaults: { gate } }), "invalid_input");
    await f.call("project.update", update);
    await f.call("project.update", { id: "demo", settings: { autoLaunch: { worker: true } } });
    const brief = briefSchema.parse(await f.call("task.start", { id }, "agent"));
    expect(brief.checks).toEqual([{ id: "test", run: "make test", files: null }]);
    expect(existsSync(join(f.repo, ".fctry", "gate.json"))).toBe(false);
    mkdirSync(join(f.repo, ".fctry"), { recursive: true });
    writeFileSync(join(f.repo, ".fctry", "gate.json"), JSON.stringify({ schema: 1, checks: [] }));
    await f.call("project.update", { id: "demo", settings: { gate: null } });
    const next = briefSchema.parse(await f.call("task.start", { id }, "agent"));
    expect(next.checks).toEqual([]);
  });

  it("names the project's gate checks and the rounds left", async () => {
    mkdirSync(join(f.repo, ".fctry"));
    writeFileSync(
      join(f.repo, ".fctry", "gate.json"),
      JSON.stringify({
        schema: 1,
        checks: [
          { id: "lint", run: "pnpm lint", files: ["src/**"] },
          { id: "test", run: "pnpm test" },
        ],
      }),
    );
    const id = await buildTask();
    f.engine.store.tasks.update(id, { red_rounds: 1 });
    const brief = briefSchema.parse(await f.call("task.start", { id }, "agent"));
    expect(brief.checks).toEqual([
      { id: "lint", run: "pnpm lint", files: ["src/**"] },
      { id: "test", run: "pnpm test", files: null },
    ]);
    expect(brief.limits).toEqual({
      maxRedRounds: 3,
      maxFixRounds: 1,
      redRoundsLeft: 2,
      fixRoundsLeft: 1,
    });
  });
});

describe("gate outcome", () => {
  it("sends a red gate back with a red round and escalates when the report does not change", async () => {
    const id = await buildTask();
    await f.call("task.start", { id }, "agent");
    const red = async () => {
      f.moveTo(id, "validating");
      const run = f.engine.store.gateRuns.insert({
        taskId: id,
        trigger: "stage",
        finishedAt: new Date().toISOString(),
        changeKey: null,
        head: null,
        configSha: null,
        green: false,
        checks: [
          {
            id: "ok-file",
            status: "fail",
            lines: ["took 12 ms"],
            fix: null,
            reason: null,
            durationMs: 12,
          },
        ],
        report: "✖ ok-file\ntook 12 ms\ngate: RED (ok-file)",
      });
      f.engine.emit({
        projectId: "demo",
        taskId: id,
        type: "gate.started",
        actor: "system",
        data: { runId: run.id, trigger: "stage", checks: ["ok-file"] },
      });
      f.engine.emit({
        projectId: "demo",
        taskId: id,
        type: "gate.finished",
        actor: "system",
        data: { runId: run.id, green: false, failed: ["ok-file"] },
      });
      await settled(f.engine);
    };
    await red();
    expect(task(id)).toMatchObject({ stage: "building", status: "active", red_rounds: 1 });
    await red();
    expect(task(id)).toMatchObject({
      stage: "building",
      status: "needs_human",
      red_rounds: 2,
      needs_human_reason: "Gate report did not change between rounds: ok-file",
    });
    expect(detail(await f.call("task.get", { id })).attention).toEqual({
      source: "needs_human",
      reason: "Gate report did not change between rounds: ok-file",
      tab: "gates",
    });
  });

  it("refuses to hand an unchanged worktree to the gate after a red run", async () => {
    const id = await buildTask();
    const worktree = (await f.call<Brief>("task.start", { id }, "agent")).task.worktree?.path ?? "";
    const project = await f.call<Project>("project.get", { id: "demo" });
    f.engine.store.gateRuns.insert({
      taskId: id,
      trigger: "stage",
      finishedAt: new Date().toISOString(),
      changeKey: await currentChangeKey(task(id), project),
      head: null,
      configSha: null,
      green: false,
      checks: [{ id: "lint", status: "fail", lines: [], fix: null, reason: null, durationMs: 1 }],
      report: "✖ lint\ngate: RED (lint)",
    });
    f.engine.store.tasks.update(id, { red_rounds: 1 });
    await rejects(
      f.call("task.advance", { id }, "agent"),
      "guard_failed",
      "Nothing changed since the red gate run; fix the failed checks first",
    );
    expect(task(id)).toMatchObject({ stage: "building", red_rounds: 1 });
    writeFileSync(join(worktree, "fix.txt"), "fixed\n");
    await f.call("task.advance", { id }, "agent");
    expect(task(id).stage).toBe("validating");
  });
});

describe("read models", () => {
  it("tells a human what happens next", async () => {
    const id = await buildTask();
    const say = async () => detail(await f.call("task.get", { id })).humanNext;
    expect(await say()).toBe("Waiting for you in Ready");
    await f.call("task.start", { id, agent: { label: "claude-1", harness: "claude" } }, "agent");
    expect(await say()).toBe("claude-1 is attached to Building.");
    // The page offers no second agent beside the session, like the card.
    expect(detail(await f.call("task.get", { id })).agentAttached).toBe(true);
    // Half an hour without an event and no herdr agent: stale, like the card says.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 31 * 60_000 });
    try {
      expect(detail(await f.call("task.get", { id })).stale).toBe(true);
      expect(await say()).toBe("No agent attached.");
    } finally {
      vi.useRealTimers();
    }
    f.moveTo(id, "validating");
    expect(await say()).toBe("Waiting for the gate.");
    f.moveTo(id, "reviewing");
    expect(await say()).toBe("No agent attached.");
    expect(detail(await f.call("task.get", { id })).agentAttached).toBe(false);
    f.moveTo(id, "pr");
    expect(await say()).toBe("Waiting for the pull request to merge.");
    await f.call("task.pause", { id, handover }, "ui");
    expect(await say()).toBe("Paused. Resume the agent to pick up the handover.");
    // A human who pauses is named as the human, not as the agent whose session ended.
    expect(f.engine.store.handovers.latest(id)?.by).toBe("ui");
  });

  it("counts the latest command result for the current change on the validating card", async () => {
    const id = await buildTask();
    const brief = await f.call<Brief>("task.start", { id }, "agent");
    f.moveTo(id, "validating");
    const changeKey = await currentChangeKey(
      task(id),
      await f.call<Project>("project.get", { id: "demo" }),
    );
    const record = (passed: boolean) =>
      f.engine.store.proofs.insert({
        taskId: id,
        criterionId: "P1",
        kind: "command",
        command: "test -f ok.txt",
        expectExit: 0,
        expectOutput: null,
        exitCode: passed ? 0 : 1,
        claim: "ok file exists",
        passed,
        changeKey,
        transcriptPath: null,
        artifactPath: null,
        caption: null,
        mime: null,
      });
    const passing = async () => {
      const board = boardSchema.parse(await f.call("board.get", { area: "build" }));
      return board.columns.flatMap((column) => column.cards).find((card) => card.id === id)?.proofs
        .passing;
    };
    record(true);
    expect(await passing()).toBe(1);
    record(false);
    expect(await passing()).toBe(0);
    record(true);
    writeFileSync(join(brief.task.worktree?.path ?? "", "other.txt"), "a different change");
    expect(await passing()).toBe(0);
  });

  it("shows new diff counts on the Building card right after a commit", async () => {
    const id = await buildTask();
    const worktree = (await f.call<Brief>("task.start", { id }, "agent")).task.worktree?.path ?? "";
    const diffOf = async () =>
      boardSchema
        .parse(await f.call("board.get", { area: "build" }))
        .columns.flatMap((column) => column.cards)
        .find((candidate) => candidate.id === id)?.diff;
    writeFileSync(join(worktree, "a.txt"), "one\n");
    gitIn(worktree, "add", "a.txt");
    gitIn(worktree, "commit", "-q", "-m", "a");
    expect(await diffOf()).toEqual({ added: 1, removed: 0, files: 1 });
    writeFileSync(join(worktree, "b.txt"), "two\nthree\n");
    gitIn(worktree, "add", "b.txt");
    gitIn(worktree, "commit", "-q", "-m", "b");
    // No event was written: the commit alone must invalidate the cached counts.
    expect(await diffOf()).toEqual({ added: 3, removed: 0, files: 2 });
  });

  it("says on the card whether an agent is attached, which the last agent's name does not", async () => {
    const id = await buildTask();
    const card = async () =>
      boardSchema
        .parse(await f.call("board.get", { area: "build" }))
        .columns.flatMap((column) => column.cards)
        .find((candidate) => candidate.id === id);
    expect((await card())?.agentAttached).toBe(false);
    await f.call("task.start", { id, agent: { label: "claude-1", harness: "claude" } }, "agent");
    expect(await card()).toMatchObject({ agentAttached: true, hasActivityTab: true });
    await f.call("task.pause", { id, handover }, "agent");
    expect(await card()).toMatchObject({ agentAttached: false, agent: { label: "claude-1" } });
  });

  it("orders a column by what needs the human, then priority, then age", async () => {
    await addProject();
    const start = async (title: string, priority?: number) => {
      const { id } = await f.call<{ id: string }>("task.create", {
        project: "demo",
        kind: "build",
        title,
        spec: SPEC,
        ...(priority === undefined ? {} : { priority }),
      });
      await f.call("task.start", { id }, "agent");
      return id;
    };
    const usual = await start("Usual");
    const urgent = await start("Urgent", 1);
    const paused = await start("Paused", 3);
    const building = async () =>
      boardSchema
        .parse(await f.call("board.get", { area: "build" }))
        .columns.find((column) => column.stage.id === "building")
        ?.cards.map((card) => card.id);
    expect(await building()).toEqual([urgent, usual, paused]);
    await f.call("task.pause", { id: paused, handover }, "agent");
    expect(await building()).toEqual([paused, urgent, usual]);
  });

  it("does not offer an activity timeline for a process with only the ticket tab", async () => {
    await addProject();
    f.engine.processes.add("example", {
      ...f.engine.processes.effective("demo", "core/build"),
      id: "brief",
      idPrefix: "Z",
      detailTabs: ["ticket"],
    });
    const process = "example/brief";
    const { id } = await f.call<{ id: string }>("task.create", {
      project: "demo",
      process,
      title: "Check ticket",
      spec: SPEC,
    });
    await f.call("task.start", { id, agent: { label: "local", harness: "claude" } }, "agent");
    const board = boardSchema.parse(await f.call("board.get", { area: "build", process }));
    expect(board.columns.flatMap((column) => column.cards)).toContainEqual(
      expect.objectContaining({ id, agentAttached: true, hasActivityTab: false }),
    );
  });

  it("reads the diff of one changed file, tracked or untracked, and of no other path", async () => {
    const id = await buildTask();
    const worktree = (await f.call<Brief>("task.start", { id }, "agent")).task.worktree?.path ?? "";
    writeFileSync(join(worktree, "a.txt"), "one\n");
    gitIn(worktree, "add", "a.txt");
    gitIn(worktree, "commit", "-q", "-m", "a");
    writeFileSync(join(worktree, "new file.txt"), "two\n");
    const read = (path: string) =>
      f.call<{ diff: string; lines: number }>("diff.file", { id, path });

    const tracked = await read("a.txt");
    expect(tracked.diff).toContain("+one\n");
    expect(tracked.lines).toBe(tracked.diff.split("\n").length - 1);
    expect((await read("new file.txt")).diff).toContain("+two\n");
    await rejects(read("README.md"), "not_found", `README.md is not changed in ${id}`);
    // A wildcard is a file name here, not a pattern over the changed files.
    await rejects(read("*.txt"), "not_found");
    // A path outside the worktree is never read, whatever is there.
    writeFileSync(join(worktree, "..", "outside.txt"), "secret\n");
    const outside = await read("../outside.txt").catch((error: unknown) => error);
    expect(outside).toBeInstanceOf(FctryError);
  });

  it("reads the bytes of either side of a changed file and of no other path", async () => {
    const committed = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]);
    const gone = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 9]);
    writeFileSync(join(f.repo, "shot.png"), committed);
    writeFileSync(join(f.repo, "gone.png"), gone);
    gitIn(f.repo, "add", "shot.png", "gone.png");
    gitIn(f.repo, "commit", "-q", "-m", "images");
    const id = await buildTask();
    const worktree = (await f.call<Brief>("task.start", { id }, "agent")).task.worktree?.path ?? "";
    const changed = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 3, 4, 5]);
    const added = Buffer.from([0x89, 0x50, 0x4e, 0x47, 7]);
    writeFileSync(join(worktree, "shot.png"), changed);
    rmSync(join(worktree, "gone.png"));
    writeFileSync(join(worktree, "new.png"), added);
    writeFileSync(join(f.root, "secret.txt"), "secret\n");
    symlinkSync(join(f.root, "secret.txt"), join(worktree, "link.png"));
    const read = (path: string, side: "old" | "new") => diffBlob(f.engine, id, path, side);

    expect((await read("shot.png", "old")).equals(committed)).toBe(true);
    expect((await read("shot.png", "new")).equals(changed)).toBe(true);
    expect((await read("new.png", "new")).equals(added)).toBe(true);
    await rejects(read("new.png", "old"), "not_found");
    expect((await read("gone.png", "old")).equals(gone)).toBe(true);
    await rejects(read("gone.png", "new"), "not_found");
    await rejects(read("README.md", "new"), "not_found", `README.md is not changed in ${id}`);
    // An untracked symlink is never followed out of the worktree.
    await rejects(read("link.png", "new"), "not_found");
    const outside = await read("../outside.png", "new").catch((error: unknown) => error);
    expect(outside).toBeInstanceOf(FctryError);
  });

  it("counts the board summary over the selected process only", async () => {
    await addProject();
    const { id } = await f.call<{ id: string }>("task.create", {
      project: "demo",
      process: "core/improve",
      title: "Enforce: lint",
      input: { class: "lint" },
    });
    f.moveTo(id, "working");
    const maintain = boardSchema.parse(await f.call("board.get", { area: "maintain" }));
    expect(maintain.summary.inFlight).toBe(0);
    const improve = boardSchema.parse(
      await f.call("board.get", { area: "maintain", process: "core/improve" }),
    );
    expect(improve.summary.inFlight).toBe(1);
    // The rail follows the selected process like the summary does.
    f.engine.store.tasks.update(id, { status: "needs_human", needs_human_reason: "Stuck" });
    const maintainRail = boardSchema.parse(await f.call("board.get", { area: "maintain" }));
    expect(maintainRail.needsYou).toEqual([]);
    expect(maintainRail.summary.needsYou).toBe(0);
    const improveRail = boardSchema.parse(
      await f.call("board.get", { area: "maintain", process: "core/improve" }),
    );
    expect(improveRail.needsYou.map((row) => row.taskId)).toEqual([id]);
    expect(improveRail.summary.needsYou).toBe(1);
  });

  it("shows a stage a project plugin inserted as a column on the all-projects board", async () => {
    const id = await buildTask();
    f.engine.processes.setPatches(
      "audit",
      [
        {
          process: "core/build",
          insertStages: [
            {
              after: "validating",
              stage: { id: "audit", title: "Audit", card: "gates", skill: null, driver: "system" },
              guards: [],
            },
          ],
        },
      ],
      "demo",
    );
    f.moveTo(id, "audit");
    const board = boardSchema.parse(await f.call("board.get", { area: "build" }));
    expect(board.columns.map((column) => column.stage.id)).toEqual([
      "ready",
      "building",
      "validating",
      "audit",
      "reviewing",
      "pr",
      "merged",
    ]);
    expect(board.columns[3]?.cards.map((card) => card.id)).toEqual([id]);
  });

  it("lists needs-you rows in the spec's order and fits the view schemas", async () => {
    const id = await buildTask("Escalated");
    await f.call("task.create", { project: "demo", kind: "build", title: "Paused", spec: SPEC });
    await f.call("task.pause", { id: "B-2", handover });
    f.engine.store.tasks.update(id, { status: "needs_human", needs_human_reason: "Gate is red" });
    const dashboard = dashboardSchema.parse(await f.call("dashboard.get", {}));
    expect(dashboard.needsYou.map((row) => [row.taskId, row.source, row.reason])).toEqual([
      ["B-1", "needs_human", "Gate is red"],
      ["B-2", "paused", handover.summary],
    ]);
    expect(dashboard.areaCounts.build).toBe(2);
    const board = boardSchema.parse(await f.call("board.get", { area: "build" }));
    expect(board.columns.map((column) => column.stage.id)).toEqual([
      "ready",
      "building",
      "validating",
      "reviewing",
      "pr",
      "merged",
    ]);
    expect(board.columns[0]?.cards.map((card) => card.id)).toEqual(["B-1", "B-2"]);
    expect(board.columns[0]?.cards[1]?.paused?.summary).toBe(handover.summary);
    const maintain = boardSchema.parse(await f.call("board.get", { area: "maintain" }));
    expect(maintain.processes.map((p) => p.ref)).toEqual(["core/maintain", "core/improve"]);
    const detail: TaskDetail = taskDetailSchema.parse(await f.call("task.get", { id }));
    expect(detail.process.id).toBe("build");
  });

  it("returns task events through task.wait as they happen", async () => {
    const id = await buildTask();
    const since = f.engine.store.events.latestId();
    const waiting = f.engine.invoke("task.wait", { id, sinceEvent: since, timeoutMs: 5000 }, "cli");
    await f.call("task.note", { id, text: "hello" });
    const result = (await waiting) as { events: { type: string }[] };
    expect(result.events.map((event) => event.type)).toEqual(["task.note"]);
  });
});

describe("pr.set and the Maintain card", () => {
  const url = "https://github.com/acme/demo/pull/4";
  const clean = {
    ci: "passing",
    checks: [{ name: "test", state: "passing" }],
    conflicts: false,
    behind: 0,
    mergeable: true,
  };

  async function maintainTask(): Promise<string> {
    await addProject();
    const created = await f.call<{ id: string }>("task.create", {
      project: "demo",
      kind: "maintain",
      title: "Bump zod from 4.0.5 to 4.1.0",
      input: {
        pr: { number: 4, url, headRef: "dependabot/npm_and_yarn/zod", author: "dependabot[bot]" },
        update: { ecosystem: "npm", package: "zod", from: "4.0.5", to: "4.1.0", semver: "minor" },
      },
    });
    return created.id;
  }

  async function card(id: string) {
    const board = boardSchema.parse(await f.call("board.get", { area: "maintain" }));
    const found = board.columns.flatMap((column) => column.cards).find((one) => one.id === id);
    if (found === undefined) throw new Error(`no card ${id}`);
    return found;
  }

  const report = (id: string, facts: Record<string, unknown>) =>
    f.call<Task>("pr.set", { id, number: 4, url, state: "open", ...facts }, "agent");

  it("distinguishes a human merge prompt from a question at the same stage", async () => {
    const id = await maintainTask();
    await report(id, clean);
    f.moveTo(id, "ready");
    expect((await card(id)).attention?.mergePrompt).toBe(true);
    await f.call("decision.ask", { id, question: "Can we drop Node 20?" }, "agent");
    expect((await card(id)).attention).toEqual({
      source: "awaiting_human",
      reason: "1 question waits for your answer",
    });
  });

  it("does not apply a delayed report to a replaced PR or advance on a superseded merge", async () => {
    const id = await maintainTask();
    const previous = (await report(id, clean)).pr;
    const current = await report(id, {
      number: 7,
      url: "https://github.com/acme/demo/pull/7",
      ...clean,
    });
    await report(id, { ifPr: previous, mergeable: false });
    await report(id, { ifPr: previous, state: "merged" });
    expect(task(id)).toMatchObject({ stage: "inbox", status: "active", pr: current.pr });
    await report(id, { ifPr: null, ...clean });
    expect(task(id).pr).toEqual(current.pr);
  });

  it("shows the update's ecosystem and mergeable only with every fact reported", async () => {
    const id = await maintainTask();
    expect((await card(id)).update).toEqual({
      ecosystem: "npm",
      package: "zod",
      from: "4.0.5",
      to: "4.1.0",
      semver: "minor",
    });
    expect((await card(id)).pr).toBeNull();

    // Mergeable without conflicts and behind reported is no evidence, whatever the card shows.
    await report(id, { ci: "passing", mergeable: true });
    expect((await card(id)).pr).toMatchObject({ conflicts: false, behind: 0, mergeable: false });
    await report(id, clean);
    expect((await card(id)).pr).toMatchObject({ ci: "passing", mergeable: true });

    // Neither a flag by itself nor a partial update can reuse the previous green snapshot.
    for (const partial of [
      { mergeable: true },
      { mergeable: true, ci: "passing", conflicts: false, behind: 0 },
      { mergeable: true, ci: "passing", checks: clean.checks, behind: 0 },
      { mergeable: true, ci: "passing", checks: clean.checks, conflicts: false },
      { mergeable: true, checks: clean.checks, conflicts: false, behind: 0 },
    ]) {
      await report(id, clean);
      await report(id, partial);
      expect((await card(id)).pr).toMatchObject({ ci: "passing", mergeable: false });
    }

    // A pull request recorded before mergeable existed never counts.
    f.engine.store.tasks.update(id, {
      pr: { number: 4, url, state: "open", ci: "passing", checks: [], conflicts: false, behind: 0 },
    });
    expect((await card(id)).pr).toMatchObject({
      ci: "passing",
      conflicts: false,
      mergeable: false,
    });
  });

  it("keeps mergeable only while a report brings no new facts for the same open pull request", async () => {
    const id = await maintainTask();
    await report(id, clean);

    // A report of the state alone (or of comments) keeps every fact.
    await report(id, { comments: 2 });
    expect(task(id).pr).toMatchObject({ ...clean, comments: 2 });
    expect((await card(id)).pr?.mergeable).toBe(true);

    // New CI without mergeable drops it, and keeps the other facts.
    await report(id, { ci: "pending" });
    expect(task(id).pr).toMatchObject({ ci: "pending", conflicts: false, behind: 0 });
    expect(task(id).pr).not.toHaveProperty("mergeable");
    expect((await card(id)).pr?.mergeable).toBe(false);

    for (const facts of [{ checks: [] }, { conflicts: false }, { behind: 0 }]) {
      await report(id, clean);
      await report(id, facts);
      expect((await card(id)).pr?.mergeable).toBe(false);
    }

    // Another URL for the same number is another claim.
    await report(id, clean);
    await f.call("pr.set", { id, number: 4, url: `${url}/`, state: "open" }, "agent");
    expect((await card(id)).pr?.mergeable).toBe(false);

    // Closed and reopened: the old claim is gone.
    await report(id, clean);
    await f.call("pr.set", { id, number: 4, url, state: "closed" }, "agent");
    expect((await card(id)).pr?.mergeable).toBe(false);
    await report(id, {});
    expect((await card(id)).pr?.mergeable).toBe(false);

    // Conflicts never count, whatever was claimed.
    await report(id, { ...clean, conflicts: true });
    expect((await card(id)).pr).toMatchObject({ conflicts: true, mergeable: false });

    // Another pull request starts from nothing.
    await report(id, clean);
    await f.call(
      "pr.set",
      { id, number: 5, url: "https://github.com/acme/demo/pull/5", state: "open" },
      "agent",
    );
    expect(task(id).pr).toEqual({
      number: 5,
      url: "https://github.com/acme/demo/pull/5",
      state: "open",
    });
    expect((await card(id)).pr?.mergeable).toBe(false);
  });
});
