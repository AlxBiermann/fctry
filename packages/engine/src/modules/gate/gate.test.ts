import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  FctryError,
  processSchema,
  reportHash,
  type Actor,
  type FactoryEvent,
  type GateRun,
  type GateView,
  type NewEvent,
  type Proof,
  type ProofList,
} from "@fctry/core";
import { openStore } from "../../store/index.ts";
import type { Engine, GateCheckRegistry, RegisteredGateCheck, Store } from "../../types.ts";
import { gateModule } from "./index.ts";
import { globToRegExp } from "./glob.ts";

const BUILD_PROCESS = processSchema.parse(
  JSON.parse(
    readFileSync(
      new URL("../../../../../plugins/core/processes/build.json", import.meta.url),
      "utf8",
    ),
  ),
);

const SPEC = [
  "## Goal",
  "Show a greeting.",
  "## Scope",
  "- src/**",
  "## Proof criteria",
  "- **P1** ok file exists: `test -f ok.txt` exits 0",
  "- **P2** says hello: `echo hello world` exits 0 and its output matches `^hello`",
  "- **P3** says bye: `echo hello` exits 0 and its output matches `^bye$`",
  "- **P4** (screenshot) the page renders",
].join("\n");

let dir: string;
let home: string;
let repo: string;
let worktree: string;
let store: Store;
let engine: Engine;
let events: FactoryEvent[];
let pluginChecks: RegisteredGateCheck[];

function sh(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
    },
  });
}

function writeGate(config: unknown, root = repo): void {
  mkdirSync(join(root, ".fctry"), { recursive: true });
  writeFileSync(join(root, ".fctry", "gate.json"), JSON.stringify(config));
}

function call<T>(name: string, input: unknown, actor: Actor = "agent"): Promise<T> {
  const handler = gateModule.handlers[name as keyof typeof gateModule.handlers];
  if (handler === undefined) throw new Error(`no handler ${name}`);
  return Promise.resolve(handler(input, { actor, engine })) as Promise<T>;
}

async function runGate(): Promise<GateRun> {
  await call<GateRun>("gate.run", { id: "B-1" });
  const view = await call<GateView>("gate.get", { id: "B-1", wait: true });
  if (view.run?.finishedAt == null) throw new Error("gate did not finish");
  return view.run;
}

function check(run: GateRun, id: string) {
  const found = run.checks.find((c) => c.id === id);
  if (found === undefined) throw new Error(`no check ${id}`);
  return found;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fctry-gate-"));
  home = join(dir, "home");
  repo = join(dir, "repo");
  worktree = join(dir, "repo-worktrees", "B-1");
  mkdirSync(home);
  mkdirSync(repo);
  sh(repo, ["init", "-q", "-b", "main"]);
  writeFileSync(join(repo, "README.md"), "demo\n");
  sh(repo, ["add", "."]);
  sh(repo, ["commit", "-q", "-m", "init"]);
  sh(repo, ["worktree", "add", "-q", "-b", "fctry/b-1-demo", worktree, "main"]);
  mkdirSync(join(worktree, "src"));
  writeFileSync(join(worktree, "src", "a.ts"), "export {};\n");

  store = openStore(join(home, "fctry.db"));
  store.projects.insert({
    id: "demo",
    name: "demo",
    repoPath: repo,
    defaultBranch: "main",
    harness: "claude",
    settings: { worktrees: true, autoLaunch: { reviewer: true, worker: false }, agents: {} },
  });
  store.tasks.insert({
    id: "B-1",
    project_id: "demo",
    kind: "build",
    process_id: "core/build",
    stage: "building",
    status: "active",
    title: "Demo",
    priority: 2,
    ticket: null,
    input: null,
    spec_md: null,
    spec_frozen_hash: null,
    spec_frozen_at: null,
    worktree_path: worktree,
    branch: "fctry/b-1-demo",
    base_ref: "main",
    pr: null,
    agent: null,
    fix_rounds: 0,
    red_rounds: 0,
    last_red_hash: null,
    needs_human_reason: null,
    parent_task_id: null,
    started_at: null,
    finished_at: null,
  });

  events = [];
  pluginChecks = [];
  const gateChecks: GateCheckRegistry = {
    register: (c) => pluginChecks.push(c),
    list: (projectId) =>
      pluginChecks.filter((c) => c.projectId === null || c.projectId === projectId),
    removePlugin: () => undefined,
  };
  engine = {
    home,
    store,
    gateChecks,
    processes: { effective: () => BUILD_PROCESS },
    emit: (event: NewEvent) => {
      const row = store.events.append(event);
      events.push(row);
      return row;
    },
  } as unknown as Engine;
});

afterEach(async () => {
  await gateModule.stop?.(engine);
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("glob", () => {
  it("matches `*`, `?` and `**` per the gate rules", () => {
    expect(globToRegExp("src/**").test("src/a/b.ts")).toBe(true);
    expect(globToRegExp("src/*.ts").test("src/a/b.ts")).toBe(false);
    expect(globToRegExp("**/*.md").test("README.md")).toBe(true);
    expect(globToRegExp("**/*.md").test("docs/x/y.md")).toBe(true);
    expect(globToRegExp("a?.ts").test("ab.ts")).toBe(true);
    expect(globToRegExp("a?.ts").test("a/.ts")).toBe(false);
    expect(globToRegExp("a.ts").test("abts")).toBe(false);
  });
});

describe("gate run", () => {
  it("runs project, manifest, in-process and proofs checks in order with pass, fail and skip", async () => {
    writeGate({
      schema: 1,
      checks: [
        { id: "ok", run: "true" },
        { id: "bad", run: "echo one; echo boom >&2; exit 3", fix: "make it not boom" },
        { id: "docs", run: "false", files: ["docs/**"] },
        { id: "src", run: "true", files: ["src/**"] },
      ],
    });
    pluginChecks.push(
      {
        id: "demo:audit",
        pluginId: "demo",
        projectId: null,
        kind: "command",
        config: { id: "audit", run: "true" },
      },
      {
        id: "demo:fn",
        pluginId: "demo",
        projectId: null,
        kind: "function",
        run: (ctx) =>
          Promise.resolve({ status: "fail", lines: [ctx.changedFiles.join(",")], fix: "fix fn" }),
      },
      {
        id: "other:hidden",
        pluginId: "other",
        projectId: "elsewhere",
        kind: "function",
        run: () => Promise.resolve({ status: "pass", lines: [] }),
      },
    );

    const run = await runGate();

    expect(run.checks.map((c) => [c.id, c.status])).toEqual([
      ["ok", "pass"],
      ["bad", "fail"],
      ["docs", "skip"],
      ["src", "pass"],
      ["demo:audit", "pass"],
      ["demo:fn", "fail"],
      ["proofs", "skip"],
    ]);
    expect(check(run, "bad").lines).toEqual(["one", "boom"]);
    expect(check(run, "docs").reason).toBe("no changed file matches");
    expect(check(run, "demo:fn").lines).toEqual(["src/a.ts"]);
    expect(check(run, "proofs").reason).toBe("task has no proof criteria");
    expect(run.green).toBe(false);
    expect(run.report?.split("\n")).toEqual([
      "✔ ok",
      "✖ bad",
      "one",
      "boom",
      "fix: make it not boom",
      "✔ docs",
      "✔ src",
      "✔ demo:audit",
      "✖ demo:fn",
      "src/a.ts",
      "fix: fix fn",
      "✔ proofs",
      "gate: RED (bad, demo:fn)",
    ]);
    expect(run.changeKey).toMatch(/^[0-9a-f]{64}$/);
    expect(run.head).toBe(sh(worktree, ["rev-parse", "HEAD"]).trim());

    expect(events.map((e) => e.type)).toEqual([
      "gate.started",
      ...Array<string>(7).fill("gate.check_finished"),
      "gate.finished",
    ]);
    const finished = events.at(-1);
    expect(finished?.type === "gate.finished" && finished.data).toEqual({
      runId: run.id,
      green: false,
      failed: ["bad", "demo:fn"],
    });
  });

  it("ends with gate: GREEN when nothing fails", async () => {
    writeGate({ schema: 1, checks: [{ id: "ok", run: "true" }] });
    const run = await runGate();
    expect(run.green).toBe(true);
    expect(run.report?.split("\n").at(-1)).toBe("gate: GREEN");
  });

  it("runs checks with the scrubbed environment", async () => {
    process.env.FOO_TOKEN = "secret";
    process.env.GH_TOKEN = "secret";
    process.env.FCTRY_KEEP_ME = "kept";
    try {
      writeGate({ schema: 1, checks: [{ id: "env", run: "env | sort; exit 1" }] });
      const lines = check(await runGate(), "env").lines;
      expect(lines).toContain("FCTRY_GATE=1");
      expect(lines).toContain("FCTRY_TASK=B-1");
      expect(lines).toContain("CI=1");
      expect(lines).toContain("NO_COLOR=1");
      expect(lines).toContain("FCTRY_KEEP_ME=kept");
      expect(lines.some((line) => line.startsWith("FOO_TOKEN="))).toBe(false);
      expect(lines.some((line) => line.startsWith("GH_TOKEN="))).toBe(false);
    } finally {
      delete process.env.FOO_TOKEN;
      delete process.env.GH_TOKEN;
      delete process.env.FCTRY_KEEP_ME;
    }
  });

  it("keeps the last 200 output lines", async () => {
    writeGate({ schema: 1, checks: [{ id: "noisy", run: "seq 1 500; exit 1" }] });
    const lines = check(await runGate(), "noisy").lines;
    expect(lines).toHaveLength(200);
    expect(lines[0]).toBe("301");
    expect(lines.at(-1)).toBe("500");
  });

  it("kills the running check at the budget and fails it and every later check", async () => {
    writeGate({
      schema: 1,
      budgetSeconds: 1,
      checks: [
        { id: "slow", run: "sleep 20" },
        { id: "later", run: "true" },
      ],
    });
    const began = Date.now();
    const run = await runGate();
    expect(Date.now() - began).toBeLessThan(10_000);
    for (const id of ["slow", "later", "proofs"]) {
      expect(check(run, id)).toMatchObject({
        status: "fail",
        lines: ["not run: gate budget of 1 s exceeded"],
      });
    }
    expect(run.report?.split("\n").at(-1)).toBe("gate: RED (slow, later, proofs)");
  });

  it("makes an invalid gate.json the single failed check gate-config", async () => {
    writeGate({ schema: 1, checks: [{ id: "Not Kebab", run: "true" }] });
    const run = await runGate();
    expect(run.checks.map((c) => c.id)).toEqual(["gate-config"]);
    expect(check(run, "gate-config").status).toBe("fail");
    expect(check(run, "gate-config").lines[0]).toMatch(/^checks\.0\.id: /);
    expect(run.report?.split("\n").at(-1)).toBe("gate: RED (gate-config)");

    writeFileSync(join(repo, ".fctry", "gate.json"), "{ not json");
    const broken = await runGate();
    expect(broken.checks.map((c) => c.id)).toEqual(["gate-config"]);
    expect(check(broken, "gate-config").lines).toHaveLength(1);
  });

  it("reads gate.json from the main checkout, never from the worktree", async () => {
    writeGate({ schema: 1, checks: [{ id: "strict", run: "exit 1" }] });
    writeGate({ schema: 1, checks: [{ id: "loose", run: "true" }] }, worktree);
    const run = await runGate();
    expect(run.checks.map((c) => c.id)).toEqual(["strict", "proofs"]);
    expect(run.green).toBe(false);

    const view = await call<{ exists: boolean; problems: string[] }>("gate.config", {
      project: "demo",
    });
    expect(view).toMatchObject({ exists: true, problems: [] });
  });

  it("runs a user gate without writing the repo, even if a repository gate appears later", async () => {
    const config = {
      schema: 1,
      budgetSeconds: 30,
      checks: [{ id: "local", run: "test -f src/a.ts" }],
    };
    const input = { project: "demo", scope: "user", config };
    expect(await call("gate.init", input, "cli")).toEqual({
      scope: "user",
      path: null,
      exists: true,
      config,
      problems: [],
    });
    expect(existsSync(join(repo, ".fctry"))).toBe(false);
    await expect(call("gate.init", { ...input, scope: "repo" }, "cli")).rejects.toMatchObject({
      code: "conflict",
    });
    writeGate({ schema: 1, checks: [{ id: "shared", run: "exit 1" }] });
    const run = await runGate();
    expect(run.checks.map((c) => c.id)).toEqual(["local", "proofs"]);
    expect(check(run, "local").status).toBe("pass");
    expect(run.configSha).toBe(createHash("sha256").update(JSON.stringify(config)).digest("hex"));
  });

  it("creates a repository gate and refuses to replace or shadow it on init", async () => {
    const config = { schema: 1, budgetSeconds: 60, checks: [{ id: "shared", run: "exit 1" }] };
    const input = { project: "demo", scope: "repo", config };
    expect(await call("gate.init", input, "cli")).toMatchObject({
      scope: "repo",
      path: join(repo, ".fctry", "gate.json"),
      config,
    });
    for (const scope of ["repo", "user"]) {
      await expect(call("gate.init", { ...input, scope }, "cli")).rejects.toMatchObject({
        code: "conflict",
      });
    }
    expect(check(await runGate(), "shared").status).toBe("fail");
  });

  it("returns the running run to a second gate.run", async () => {
    writeGate({ schema: 1, checks: [{ id: "wait", run: "sleep 1" }] });
    const [first, second] = await Promise.all([
      call<GateRun>("gate.run", { id: "B-1" }),
      call<GateRun>("gate.run", { id: "B-1" }),
    ]);
    const third = await call<GateRun>("gate.run", { id: "B-1" });
    expect(second.id).toBe(first.id);
    expect(third.id).toBe(first.id);
    expect(first.finishedAt).toBeNull();
    const view = await call<GateView>("gate.get", { id: "B-1", wait: true });
    expect(view.run?.id).toBe(first.id);
    expect(view.run?.green).toBe(true);
    expect(view.history).toHaveLength(1);
    expect(store.gateRuns.listByTask("B-1")).toHaveLength(1);
  });

  it("starts a run when the task enters a system-driven stage", async () => {
    writeGate({ schema: 1, checks: [{ id: "ok", run: "true" }] });
    const ignored = store.events.append({
      projectId: "demo",
      taskId: "B-1",
      type: "task.stage_changed",
      actor: "agent",
      data: { from: "validating", to: "reviewing", forced: false },
    });
    await gateModule.onEvent?.(ignored, engine);
    expect(store.gateRuns.listByTask("B-1")).toHaveLength(0);
    store.tasks.update("B-1", { stage: "validating" });
    const entered = store.events.append({
      projectId: "demo",
      taskId: "B-1",
      type: "task.stage_changed",
      actor: "agent",
      data: { from: "building", to: "validating", forced: false },
    });
    await gateModule.onEvent?.(entered, engine);
    const view = await call<GateView>("gate.get", { id: "B-1", wait: true });
    expect(view.run).toMatchObject({ trigger: "stage", green: true });
    expect(events[0]).toMatchObject({ type: "gate.started", actor: "system" });
  });

  it("on start finishes a run an earlier daemon left and reruns a task still in a system stage", async () => {
    writeGate({ schema: 1, checks: [{ id: "ok", run: "true" }] });
    store.tasks.update("B-1", { stage: "validating" });
    const stale = store.gateRuns.insert({
      taskId: "B-1",
      trigger: "stage",
      finishedAt: null,
      changeKey: null,
      head: null,
      configSha: null,
      green: null,
      checks: [
        { id: "ok", status: "pass", lines: [], fix: null, reason: null, durationMs: 1 },
        { id: "proofs", status: "run", lines: [], fix: null, reason: null, durationMs: null },
      ],
      report: null,
    });
    await gateModule.start?.(engine);
    const view = await call<GateView>("gate.get", { id: "B-1", wait: true });
    expect(view.run).toMatchObject({ trigger: "stage", green: true });
    expect(view.run?.id).not.toBe(stale.id);
    const old = store.gateRuns.get(stale.id);
    expect(old?.green).toBe(false);
    expect(old?.report?.split("\n")).toEqual([
      "✔ ok",
      "✖ proofs",
      "not run: the daemon stopped during the run",
      "gate: RED (proofs)",
    ]);
  });

  it("reruns a task continued in a system stage whose run finished while it was paused", async () => {
    writeGate({ schema: 1, checks: [{ id: "ok", run: "true" }] });
    store.tasks.update("B-1", { stage: "validating", status: "paused" });
    const continued = (taskStage: string) => {
      store.tasks.update("B-1", { stage: taskStage, status: "active" });
      return store.events.append({
        projectId: "demo",
        taskId: "B-1",
        type: "task.continued",
        actor: "agent",
        data: { sessionId: "s", handoverId: null },
      });
    };
    await gateModule.onEvent?.(continued("building"), engine);
    expect(store.gateRuns.listByTask("B-1")).toHaveLength(0);
    await gateModule.onEvent?.(continued("validating"), engine);
    const view = await call<GateView>("gate.get", { id: "B-1", wait: true });
    expect(view.run).toMatchObject({ trigger: "stage", green: true });
  });

  it("on start runs an active task in a system stage that has no run", async () => {
    writeGate({ schema: 1, checks: [{ id: "ok", run: "true" }] });
    store.tasks.update("B-1", { stage: "validating" });
    await gateModule.start?.(engine);
    const view = await call<GateView>("gate.get", { id: "B-1", wait: true });
    expect(view.run).toMatchObject({ trigger: "stage", green: true });
  });

  it("treats a removed worktree as no worktree: change key null, commands in the repository", async () => {
    store.tasks.update("B-1", { spec_md: SPEC, spec_frozen_hash: "frozen" });
    writeGate({ schema: 1, checks: [{ id: "where", run: "pwd; exit 1" }] });
    sh(repo, ["worktree", "remove", "--force", worktree]);

    const run = await runGate();
    expect(run.changeKey).toBeNull();
    expect(run.head).toBeNull();
    expect(check(run, "where").lines.at(-1)).toMatch(/\/repo$/);

    const list = await call<ProofList>("proof.list", { id: "B-1" });
    expect(list.changeKey).toBeNull();
    const proof = await call<Proof>("proof.run", { id: "B-1", criterion: "P2" });
    expect(proof).toMatchObject({ passed: true, changeKey: null });
    const png = join(dir, "shot.png");
    writeFileSync(png, "png");
    const attached = await call<Proof>("proof.attach", {
      id: "B-1",
      kind: "screenshot",
      path: png,
    });
    expect(attached.changeKey).toBeNull();
  });

  it("reports an unknown run as not_found", async () => {
    await expect(call("gate.get", { id: "B-1", run: "nope" })).rejects.toMatchObject({
      code: "not_found",
    });
  });
});

describe("proofs", () => {
  beforeEach(() => {
    store.tasks.update("B-1", { spec_md: SPEC, spec_frozen_hash: "frozen" });
    writeGate({ schema: 1, checks: [] });
  });

  it.each([
    [SPEC.replace("Show a greeting.", ""), "Goal is empty"],
    [null, "The task has no spec."],
  ])("fails the proofs check for a damaged frozen spec: %s", async (markdown, reason) => {
    store.tasks.update("B-1", { spec_md: markdown });
    const run = await runGate();
    expect(run.green).toBe(false);
    expect(check(run, "proofs")).toMatchObject({
      status: "fail",
      lines: ["The frozen spec is not valid.", reason],
    });
    await expect(call("proof.list", { id: "B-1" })).rejects.toMatchObject({
      code: "conflict",
      reasons: [reason],
    });
    expect(store.proofs.listByTask("B-1")).toEqual([]);
  });

  it("gives two identical red runs the same report hash", async () => {
    const first = await runGate();
    const second = await runGate();
    expect(first.green).toBe(false);
    expect(first.report).toContain("✖ proofs");
    expect(reportHash(first.report ?? "")).toBe(reportHash(second.report ?? ""));
  });

  it("resolves a relative proof.attach path against the task's worktree", async () => {
    mkdirSync(join(worktree, "shots"));
    writeFileSync(join(worktree, "shots", "home.png"), "worktree image");
    const proof = await call<Proof>("proof.attach", {
      id: "B-1",
      kind: "screenshot",
      path: "shots/home.png",
    });
    const sha = createHash("sha256").update("worktree image").digest("hex");
    expect(proof.artifactPath).toBe(`artifacts/B-1/${sha}.png`);
  });

  it("runs command criteria, checks regexes and needs visual proofs at the current change key", async () => {
    writeFileSync(join(worktree, "ok.txt"), "");
    const run = await runGate();
    const proofs = check(run, "proofs");
    expect(proofs.status).toBe("fail");
    expect(proofs.lines).toEqual([
      "P3 output does not match `^bye$`",
      "P4 has no screenshot at the current change",
    ]);

    const rows = store.proofs.listByTask("B-1");
    const byCriterion = (id: string): Proof => {
      const row = rows.find((p) => p.criterionId === id);
      if (row === undefined) throw new Error(`no proof for ${id}`);
      return row;
    };
    expect(byCriterion("P1")).toMatchObject({
      passed: true,
      exitCode: 0,
      changeKey: run.changeKey,
    });
    expect(byCriterion("P2").passed).toBe(true);
    expect(byCriterion("P3")).toMatchObject({ passed: false, exitCode: 0 });
    const transcript = byCriterion("P2").transcriptPath;
    expect(transcript).toBe(`transcripts/B-1/${byCriterion("P2").id}.txt`);
    expect(readFileSync(join(home, transcript ?? ""), "utf8")).toBe("hello world\n");
    expect(events.filter((e) => e.type === "proof.recorded")).toHaveLength(3);

    // A screenshot at the current change key proves P4.
    const png = join(dir, "shot.png");
    writeFileSync(png, "png bytes");
    await call<Proof>("proof.attach", {
      id: "B-1",
      criterion: "P4",
      kind: "screenshot",
      path: png,
    });
    const second = await runGate();
    expect(check(second, "proofs").lines).toEqual(["P3 output does not match `^bye$`"]);

    // The change moved: the screenshot no longer counts.
    writeFileSync(join(worktree, "src", "b.ts"), "export {};\n");
    const third = await runGate();
    expect(third.changeKey).not.toBe(second.changeKey);
    expect(check(third, "proofs").lines).toContain("P4 has no screenshot at the current change");
  });

  it("fails a command criterion whose exit code differs", async () => {
    const proof = await call<Proof>("proof.run", { id: "B-1", criterion: "P1" });
    expect(proof).toMatchObject({ criterionId: "P1", kind: "command", exitCode: 1, passed: false });
    writeFileSync(join(worktree, "ok.txt"), "");
    const again = await call<Proof>("proof.run", { id: "B-1", criterion: "P1" });
    expect(again.passed).toBe(true);
    await expect(call("proof.run", { id: "B-1", criterion: "P4" })).rejects.toMatchObject({
      code: "invalid_input",
    });
  });

  it("proof.attach copies the file by sha256 and enforces extension, presence and size", async () => {
    const png = join(dir, "shot.PNG");
    writeFileSync(png, "image");
    const proof = await call<Proof>("proof.attach", {
      id: "B-1",
      kind: "screenshot",
      path: png,
      caption: "home page",
    });
    const sha = createHash("sha256").update("image").digest("hex");
    expect(proof).toMatchObject({
      kind: "screenshot",
      passed: true,
      artifactPath: `artifacts/B-1/${sha}.png`,
      mime: "image/png",
      caption: "home page",
      criterionId: null,
    });
    expect(existsSync(join(home, "artifacts", "B-1", `${sha}.png`))).toBe(true);

    const expectError = async (input: Record<string, unknown>, code: string): Promise<void> => {
      const error: unknown = await call("proof.attach", { id: "B-1", ...input }).catch(
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(FctryError);
      expect((error as FctryError).code).toBe(code);
    };
    const txt = join(dir, "notes.txt");
    writeFileSync(txt, "x");
    await expectError({ kind: "screenshot", path: txt }, "invalid_input");
    await expectError({ kind: "video", path: png }, "invalid_input");
    await expectError({ kind: "screenshot", path: join(dir, "missing.png") }, "not_found");
    const huge = join(dir, "huge.mp4");
    writeFileSync(huge, "");
    truncateSync(huge, 200 * 1024 * 1024 + 1);
    await expectError({ kind: "video", path: huge }, "invalid_input");
    await expectError({ kind: "video", criterion: "P4", path: join(dir, "a.mp4") }, "not_found");
    const mp4 = join(dir, "a.mp4");
    writeFileSync(mp4, "v");
    await expectError({ kind: "video", criterion: "P4", path: mp4 }, "invalid_input");

    const list = await call<ProofList>("proof.list", { id: "B-1" });
    expect(list.criteria.map((c) => c.id)).toEqual(["P1", "P2", "P3", "P4"]);
    expect(list.proofs).toHaveLength(1);
    expect(list.changeKey).toMatch(/^[0-9a-f]{64}$/);
  });
});
