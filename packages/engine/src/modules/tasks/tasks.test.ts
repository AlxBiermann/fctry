import { existsSync, lstatSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FctryError,
  NO_HANDOVER_NEXT,
  boardSchema,
  briefSchema,
  dashboardSchema,
  taskDetailSchema,
} from "@fctry/core";
import type {
  AgentsView,
  Brief,
  Config,
  Project,
  Review,
  SettingsView,
  Task,
  TaskDetail,
} from "@fctry/core";
import { settled } from "../../engine.ts";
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
    f.engine.store.tasks.update(id, { status: "needs_human", needs_human_reason: "x" });
    await rejects(f.call("task.continue", { id }), "conflict");
    f.engine.store.tasks.update(id, { status: "done" });
    await rejects(f.call("task.continue", { id }), "conflict");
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
    // Text outside the criteria may change freely.
    await f.call("spec.set", { id, markdown: changed.replace("Demo", "Demo two") }, "agent");
  });
});

describe("reviews", () => {
  it("refuses a worker session and a reviewer session older than the stage", async () => {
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
      "The author does not review its own work",
    );
    const early = await f.call<Brief>("task.start", { id, role: "reviewer" }, "agent");
    f.moveTo(id, "building");
    f.moveTo(id, "reviewing");
    await rejects(
      submit(early.sessionId),
      "forbidden_actor",
      "The author does not review its own work",
    );
  });

  it("sends two changes-requested rounds back to building and escalates on the third", async () => {
    const id = await buildTask();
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
      needs_human_reason: "Review still requests changes after 2 fix rounds",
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
    // An approved spec is finished but not merged.
    const dashboard = dashboardSchema.parse(await f.call("dashboard.get", {}));
    expect(dashboard.lastDays.merged).toBe(0);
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
  });
});

describe("read models", () => {
  it("tells a human what happens next", async () => {
    const id = await buildTask();
    const say = async () => detail(await f.call("task.get", { id })).humanNext;
    expect(await say()).toBe("Waiting for you in Ready");
    await f.call("task.start", { id, agent: { label: "claude-1", harness: "claude" } }, "agent");
    expect(await say()).toBe("claude-1 is working on Building.");
    // Half an hour without an event and no herdr agent: stale, like the card says.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 31 * 60_000 });
    try {
      expect(detail(await f.call("task.get", { id })).stale).toBe(true);
      expect(await say()).toBe("No agent attached. Start or continue the task.");
    } finally {
      vi.useRealTimers();
    }
    f.moveTo(id, "validating");
    expect(await say()).toBe("Waiting for the gate.");
    f.moveTo(id, "reviewing");
    expect(await say()).toBe("No agent attached. Start or continue the task.");
    f.moveTo(id, "pr");
    expect(await say()).toBe("Waiting for the pull request to merge.");
    await f.call("task.pause", { id, handover }, "ui");
    expect(await say()).toBe("Paused. Continue the task to resume.");
    // A human who pauses is named as the human, not as the agent whose session ended.
    expect(f.engine.store.handovers.latest(id)?.by).toBe("ui");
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
    expect(await card()).toMatchObject({ agentAttached: true });
    await f.call("task.pause", { id, handover }, "agent");
    expect(await card()).toMatchObject({ agentAttached: false, agent: { label: "claude-1" } });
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
