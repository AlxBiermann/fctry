import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentRun, Brief, CommandOutput } from "@fctry/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settled } from "../../engine.ts";
import { tasksModule } from "../tasks/index.ts";
import { fixture, SPEC, type Fixture } from "../tasks/test-helpers.ts";
import { agentsModule } from "./index.ts";
import { AgentManager, managerOf } from "./manager.ts";
import { acpRuntime } from "./runtimes/acp.ts";
import { Scheduler } from "./scheduler.ts";

let f: Fixture;
let trace: string;
const id = "B-1";
const handover = {
  summary: "Parser complete",
  done: ["parser"],
  next: ["tests"],
  files: [],
  openQuestions: [],
};
const modules = [tasksModule, agentsModule];

beforeEach(async () => {
  f = await fixture(modules);
  const file = join(import.meta.dirname, "runtimes/fixtures/fake-acp.mjs");
  trace = join(f.root, "acp trace.jsonl");
  const command = `"${process.execPath}" "${file}" load "${trace}"`;
  await f.call("project.add", { path: f.repo });
  await f.call("settings.set", {
    agents: {
      "core/build": {
        runtime: { worker: { kind: "acp", command }, reviewer: { kind: "acp", command } },
      },
    },
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await f.cleanup();
});

function create(spec = SPEC) {
  return f.call("task.create", { project: "demo", kind: "build", title: "Parser", spec });
}
function inspect(task = id, runId?: string) {
  return f.call<CommandOutput<"agent.inspect">>("agent.inspect", { id: task, runId });
}
async function waitFor(state: AgentRun["state"], task = id) {
  await vi.waitFor(
    async () => {
      expect((await inspect(task)).run.state).toBe(state);
    },
    { interval: 10, timeout: 5000 },
  );
  return inspect(task);
}
async function idle() {
  await create();
  await f.call("agent.start", { id });
  return (await waitFor("idle")).run;
}

describe("agent control", () => {
  it("sends instructions literally in the first turn without changing the launcher", async () => {
    await create();
    const steering = "Check {task.id} literally.\nDo not change the API.";
    await f.call("agent.start", { id, steering }, "ui");
    const { logs } = await waitFor("idle");
    const prompts = logs.filter((line) => line.kind === "prompt");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.text).toContain("skill://core/start");
    expect(prompts[0]?.text).toContain(steering);
    expect(logs.some((line) => line.kind === "message" && line.text.includes(steering))).toBe(true);
    await f.call("agent.start", { id, launcher: "start" });
    const next = await waitFor("idle");
    expect(next.logs.filter((line) => line.kind === "prompt").at(-1)?.text).not.toContain(steering);
  });

  it("keeps the launched stage and only this ACP session's reported model and effort", async () => {
    const run = await idle();
    expect(run).toMatchObject({ launch: { stage: "building" }, model: "sonnet", effort: null });
    await f.call("agent.prompt", { id, message: "change-model" });
    await waitFor("idle");
    await f.call("agent.stop", { id });
    const history = await f.call("agent.list", { id });
    expect(history).toMatchObject([{ id: run.id, model: "opus", effort: "high" }]);
    expect(JSON.stringify(history)).not.toContain("unrelated-option-value");
  });

  it("times the current activity on the board, not the run, its heartbeats or the stage", async () => {
    const run = await idle();
    const active = managerOf(f.engine).current(id, "worker");
    if (active === undefined) throw new Error("no live run");
    const agent = async () => {
      const board = await f.call<CommandOutput<"board.get">>("board.get", { area: "build" });
      return board.columns.flatMap((column) => column.cards).find((card) => card.id === id)?.agent;
    };
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(run.startedAt) + 60_000 });
    const working = new Date().toISOString();
    active.update({ state: "working" });
    vi.setSystemTime(Date.now() + 60_000);
    active.update({ state: "working" });
    expect(await agent()).toMatchObject({
      runId: run.id,
      state: "working",
      run: { since: working },
    });
    active.update({ state: "pausing" });
    expect((await agent())?.run).toMatchObject({
      phase: "pausing",
      since: new Date().toISOString(),
    });
    await expect(f.call("task.get", { id })).resolves.toMatchObject({
      humanNext: "Agent writing a handover.",
    });
    active.update({ state: "working" });
    expect((await agent())?.run?.phase).toBeUndefined();
    await f.call("agent.stop", { id });
    expect((await agent())?.run?.since).toBeUndefined();
  });

  it("announces a model switch of an idle run once, without its launch command", async () => {
    const run = await idle();
    const active = managerOf(f.engine).current(id, "worker");
    if (active === undefined) throw new Error("no live run");
    const changes = () =>
      f.engine.store.events.list({ taskId: id, types: ["agent.model_changed"] });
    const before = changes().length;
    active.receive({ type: "model", model: " haiku ", effort: "low" });
    active.receive({ type: "model", model: "haiku", effort: "low" });
    expect(
      changes()
        .slice(before)
        .map((e) => e.data),
    ).toEqual([{ name: active.name, runId: run.id, model: "haiku", effort: "low" }]);
    expect((await inspect()).run).toMatchObject({ state: "idle", model: "haiku", effort: "low" });
    expect(JSON.stringify(changes())).not.toContain("fake-acp");
  });

  it("reserves once across competing starts, streams replies and does not advance on idle", async () => {
    await create();
    const starts = await Promise.allSettled([
      f.call("agent.start", { id }),
      f.call("agent.start", { id }),
    ]);
    expect(starts.filter((s) => s.status === "fulfilled")).toHaveLength(1);
    const { run, logs } = await waitFor("idle");
    await expect(f.call("agent.start", { id })).rejects.toMatchObject({ code: "conflict" });
    await expect(f.call("agent.prompt", { id, message: "  " })).rejects.toMatchObject({
      code: "invalid_input",
    });
    expect(
      logs.some((entry) => entry.kind === "message" && entry.text.includes("skill://core/start")),
    ).toBe(true);
    expect(run).toMatchObject({
      role: "worker",
      runtime: "acp",
      cwd: join(`${f.repo}-worktrees`, id),
      factorySessionId: null,
    });
    expect(f.engine.store.tasks.get(id)).toMatchObject({
      stage: "ready",
      status: "active",
      agent: { runId: run.id },
    });
    const brief = await f.call<Brief>("task.start", { id }, "agent");
    expect((await inspect()).run.factorySessionId).toBe(brief.sessionId);
    await f.call("agent.prompt", { id, message: "wait" });
    await expect(f.call("agent.steer", { id, message: "stop" })).rejects.toMatchObject({
      code: "conflict",
    });
    await f.call("agent.follow-up", { id, message: "queued work" });
    await f.call("agent.interrupt", { id });
    const interrupted = await waitFor("idle");
    expect(interrupted.logs.some((entry) => entry.text.includes("Dropped 1"))).toBe(true);
    expect(readFileSync(trace, "utf8")).not.toContain("queued work");
    await f.call("agent.stop", { id });
    expect((await inspect()).run.state).toBe("stopped");
    const stopped = f.engine.store.tasks.get(id);
    expect(stopped).toMatchObject({
      stage: "building",
      status: "active",
      agent: { run: { runtime: "acp", role: "worker", approval: false } },
    });
    expect(stopped?.agent?.runId).toBeUndefined();
    expect(f.engine.store.handovers.latest(id)).toBeNull();
    expect(f.engine.store.sessions.get(brief.sessionId)?.endedAt).toBeNull();
    await f.call("task.start", { id, agent: { label: "Local", harness: "claude" } }, "agent");
    expect(f.engine.store.tasks.get(id)?.agent?.run).toBeUndefined();
  });

  it("does not attribute an earlier anonymous session to a stopped launcher", async () => {
    await create();
    await f.call("task.start", { id }, "agent");
    await f.call("agent.start", { id });
    await waitFor("idle");
    await f.call("agent.stop", { id });
    await expect(f.call("task.get", { id })).resolves.toMatchObject({
      humanNext: "A session is open in Building.",
    });
  });

  it("scopes permission responses to a live run and denies agent callers", async () => {
    const run = await idle();
    await f.call("agent.prompt", { id, message: "permission" });
    const { run: blocked } = await waitFor("blocked");
    const requestId = blocked.permissions[0]?.requestId;
    expect(blocked.permissions[0]?.options).toContainEqual(
      expect.objectContaining({ id: "reject" }),
    );
    const input = { id, requestId, optionId: "reject", runId: run.id };
    await expect(f.call("agent.respond", input, "agent")).rejects.toMatchObject({
      code: "forbidden_actor",
    });
    await expect(f.call("agent.respond", { ...input, optionId: "always" })).rejects.toMatchObject({
      code: "conflict",
    });
    await expect(f.call("agent.respond", { ...input, id: "B-2" })).rejects.toMatchObject({
      code: "not_found",
    });
    await f.call("agent.respond", input);
    const after = await waitFor("idle");
    expect(after.run.permissions).toEqual([]);
    expect(
      after.logs.some(
        (entry) => entry.kind === "message" && entry.text.includes('"optionId":"reject"'),
      ),
    ).toBe(true);
    await expect(f.call("agent.respond", input)).rejects.toMatchObject({ code: "conflict" });
  });

  it("requires a real handover and loads only the matching run on resume", async () => {
    const run = await idle();
    const brief = await f.call<Brief>("task.start", { id }, "agent");
    await f.call("agent.prompt", { id, message: "wait" });
    await f.call("agent.pause", { id });
    const noHandover = await waitFor("idle");
    expect(noHandover.run.error).toContain("without a handover");
    expect(noHandover.logs.some((entry) => entry.text.includes("skill://core/pause"))).toBe(true);
    expect(f.engine.store.tasks.get(id)?.status).toBe("active");
    await f.call("task.pause", { id, sessionId: brief.sessionId, handover }, "agent");
    expect((await inspect()).run.state).toBe("paused");
    await expect(f.call("agent.start", { id })).rejects.toMatchObject({ code: "conflict" });
    await f.call("agent.resume", { id, runId: run.id, steering: "Check the parser first." });
    const next = await waitFor("idle");
    expect(next.logs.find((line) => line.kind === "prompt")?.text).toContain(
      "Check the parser first.",
    );
    expect(next.run.id).not.toBe(run.id);
    expect(next.run.externalSessionId).toBe(run.externalSessionId);
    expect(readFileSync(trace, "utf8")).toContain('"method":"session/load"');
    expect(next.logs.some((line) => line.text.includes("skill://core/continue"))).toBe(true);
    expect(f.engine.store.tasks.get(id)?.status).toBe("paused");
    expect((await f.call<Brief>("task.continue", { id }, "agent")).handover?.body).toEqual(
      handover,
    );
    await expect(f.call("agent.stop", { id, runId: run.id })).rejects.toMatchObject({
      code: "conflict",
    });
    await f.call("agent.prompt", { id, message: "crash" });
    await waitFor("failed");
    expect(f.engine.store.tasks.get(id)?.status).toBe("active");
    expect(f.engine.store.handovers.listByTask(id)).toHaveLength(1);
  });

  it.each(["new", "reused"])(
    "does not let a delayed pause stop a %s execution taking over the handover",
    async (kind) => {
      if (kind === "new") await create();
      else await idle();
      await f.call("task.start", { id }, "agent");
      // Hold the serial delivery queue, not the RPCs that commit the pause and resume.
      const release = Promise.withResolvers<undefined>();
      const deliver = agentsModule.onEvent?.bind(agentsModule);
      vi.spyOn(agentsModule, "onEvent").mockImplementationOnce(async (event, engine) => {
        await release.promise;
        await deliver?.(event, engine);
      });
      let resumed: AgentRun;
      try {
        await f.engine.invoke("task.pause", { id, handover }, "ui");
        resumed = (await f.engine.invoke(
          "agent.resume",
          { id, pausedStage: "building" },
          "ui",
        )) as AgentRun;
        await f.engine.invoke("task.continue", { id }, "agent");
      } finally {
        release.resolve(undefined);
      }
      await settled(f.engine);
      expect((await waitFor("idle")).run.id).toBe(resumed.id);
      expect(f.engine.store.tasks.get(id)?.agent?.runId).toBe(resumed.id);
      await f.call("agent.prompt", { id, runId: resumed.id, message: "next turn" });
      expect((await waitFor("idle")).logs.some((line) => line.text.includes("next turn"))).toBe(
        true,
      );
    },
  );

  it("does not load or authorize an old conversation after a change of runtime command", async () => {
    const run = await idle();
    await f.call("agent.prompt", { id, message: "permission" });
    const first = (await waitFor("blocked")).run;
    await f.call("agent.stop", { id });
    const file = join(import.meta.dirname, "runtimes/fixtures/fake-acp.mjs");
    const command = `"${process.execPath}" "${file}" resume "${trace}"`;
    await f.call("project.update", {
      id: "demo",
      settings: { agents: { "core/build": { runtime: { worker: { kind: "acp", command } } } } },
    });
    await f.call("agent.resume", { id, runId: run.id });
    await waitFor("idle");
    expect(readFileSync(trace, "utf8")).not.toContain('"method":"session/resume"');
    await f.call("agent.prompt", { id, message: "permission" });
    const second = (await waitFor("blocked")).run;
    const stale = {
      id,
      runId: first.id,
      requestId: first.permissions[0]?.requestId,
      optionId: "allow",
    };
    await expect(f.call("agent.respond", stale)).rejects.toMatchObject({ code: "conflict" });
    expect((await inspect()).run).toMatchObject({ id: second.id, state: "blocked" });
  });

  it("releases the slot after Pi handles a command without starting a turn", async () => {
    const pi = join(import.meta.dirname, "runtimes/fixtures/fake-pi.mjs");
    const command = `"${process.execPath}" "${pi}" no-session "${trace}"`;
    await f.call("settings.set", {
      scheduler: { maxConcurrentAgents: 1 },
      agents: { "core/build": { runtime: { worker: { kind: "pi", command } } } },
    });
    const run = await idle();
    expect(run.externalSessionId).toBeNull();
    expect(run.attachedAt).not.toBeNull();
    await f.call("agent.prompt", { id, message: "handled" });
    await waitFor("idle");
    await create();
    await f.call("agent.start", { id: "B-2" });
    expect((await waitFor("idle", "B-2")).run.runtime).toBe("pi");
  });

  it("recovers a lost pipe as failed, without replay or inherited approvals", async () => {
    const run = await idle();
    await f.call("agent.stop", { id });
    f.engine.store.agentRuns.update(run.id, {
      state: "blocked",
      endedAt: null,
      permissions: [{ requestId: "q", title: "Write", options: [] }],
    });
    new AgentManager(f.engine).recover();
    const history = await f.call("agent.list", { id });
    expect(history).toMatchObject([{ id: run.id, state: "failed", permissions: [] }]);
    expect(f.engine.store.tasks.get(id)?.status).toBe("active");
    expect(f.engine.store.handovers.latest(id)).toBeNull();
  });
});

describe("automatic dispatch", () => {
  it("holds a manual move until a human continues, and stops the reviewer on another move", async () => {
    await create();
    await f.call("task.override", { id, stage: "reviewing" });
    expect(await f.call("agent.list", { id })).toEqual([]);
    await f.call("task.override", { id, status: "active", mode: "continue" });
    expect((await waitFor("idle")).run.role).toBe("reviewer");
    await f.call("task.override", { id, stage: "building" });
    expect(await f.call("agent.list", { id })).toMatchObject([
      { role: "reviewer", state: "stopped" },
    ]);
  });
  it("keeps a manually started Build out of the automatic queue through spec edits", async () => {
    await f.call("settings.set", { scheduler: { autoLaunch: true } });
    await f.call("task.create", {
      project: "demo",
      kind: "build",
      title: "Check with design",
      spec: SPEC,
      input: { manualStart: true },
    });
    expect(await f.call("agent.list", { id })).toEqual([]);
    await f.call("spec.set", { id, markdown: SPEC + "\n" });
    expect(await f.call("agent.list", { id })).toEqual([]);
    expect((await f.call<CommandOutput<"task.get">>("task.get", { id })).humanNext).toContain(
      "Automatic start is off",
    );
    await create();
    await waitFor("idle", "B-2");
    expect(await f.call("agent.list", { id })).toEqual([]);
    await f.call("agent.start", { id });
    await waitFor("idle", id);
  });

  it("skips invalid Ready specs, enforces slots and starts queued work on release", async () => {
    await idle();
    await f.call("agent.prompt", { id, message: "wait" });
    await f.call("settings.set", { scheduler: { maxConcurrentAgents: 1, autoLaunch: true } });
    await create("invalid");
    await create();
    expect(await f.call("agent.list", { id: "B-2" })).toEqual([]);
    expect(await f.call("agent.list", { id: "B-3" })).toEqual([]);
    await expect(f.call("agent.start", { id: "B-2" })).rejects.toMatchObject({
      code: "guard_failed",
    });
    await f.call("agent.interrupt", { id });
    await waitFor("idle", "B-3");
    expect(f.engine.store.tasks.get("B-3")?.stage).toBe("ready");
  });

  it.each(["initializing", "attaching"])(
    "rejects a reviewer that loses its stage while %s, even before event delivery",
    async (phase) => {
      await create();
      await f.call("task.start", { id }, "agent");
      f.engine.store.tasks.update(id, { stage: "reviewing" });
      const start = acpRuntime.start.bind(acpRuntime);
      // The stage is already committed, but no scheduler callback has cleaned up the run yet.
      const returnToWorker = () => f.engine.store.tasks.update(id, { stage: "building" });
      vi.spyOn(acpRuntime, "start").mockImplementationOnce(async (input, emit) => {
        if (phase === "initializing") returnToWorker();
        const handle = await start(input, emit);
        if (phase === "attaching") returnToWorker();
        return handle;
      });
      await expect(f.call("agent.start", { id })).rejects.toMatchObject({ code: "conflict" });
      const requests = readFileSync(trace, "utf8");
      expect(requests).toContain('"method":"session/new"');
      expect(requests.includes('"method":"session/prompt"')).toBe(phase === "attaching");
      expect(await f.call("agent.list", { id })).toMatchObject([
        { role: "reviewer", state: "failed", attachedAt: null },
      ]);
      expect(f.engine.store.tasks.get(id)?.agent?.runId).toBeUndefined();
      const worker = await f.call<AgentRun>("agent.start", { id });
      expect(worker.role).toBe("worker");
      expect(f.engine.store.tasks.get(id)?.agent?.runId).toBe(worker.id);
    },
  );

  it("cancels a pending automatic review on return to building", async () => {
    await create();
    await f.call("task.start", { id }, "agent");
    const file = join(import.meta.dirname, "runtimes/fixtures/fake-acp.mjs");
    const command = `"${process.execPath}" "${file}" hang-init "${trace}"`;
    await f.call("project.update", {
      id: "demo",
      settings: { agents: { "core/build": { runtime: { reviewer: { kind: "acp", command } } } } },
    });
    f.moveTo(id, "reviewing");
    await settled(f.engine);
    const reviewer = (await waitFor("starting")).run;
    await expect(f.call("task.get", { id })).resolves.toMatchObject({
      agent: { runId: reviewer.id, run: { phase: "starting", role: "reviewer" } },
      humanNext: "Agent starting.",
    });
    f.moveTo(id, "building");
    await settled(f.engine);
    expect((await inspect(id, reviewer.id)).run.state).toBe("stopped");
    expect(f.engine.store.tasks.get(id)?.agent?.runId).toBeUndefined();
    await vi.waitFor(() => {
      expect(managerOf(f.engine).launching(id)).toBe(false);
    });
    expect((await f.call<AgentRun>("agent.start", { id })).role).toBe("worker");
  });

  it("continues dispatch and accepts cancellation while a reviewer has not initialized", async () => {
    await create();
    await f.call("task.start", { id }, "agent");
    const file = join(import.meta.dirname, "runtimes/fixtures/fake-acp.mjs");
    const command = `"${process.execPath}" "${file}" hang-init "${trace}"`;
    await f.call("project.update", {
      id: "demo",
      settings: { agents: { "core/build": { runtime: { reviewer: { kind: "acp", command } } } } },
    });
    await f.call("settings.set", { scheduler: { autoLaunch: true, maxConcurrentAgents: 2 } });
    f.moveTo(id, "reviewing");
    await settled(f.engine);
    await waitFor("starting");
    await create();
    await waitFor("idle", "B-2");
    expect((await inspect()).run.state).toBe("starting");
    await f.call("task.cancel", { id, note: "No further review" });
    expect((await inspect()).run.state).toBe("stopped");
    expect(f.engine.store.tasks.get(id)?.status).toBe("cancelled");
  });

  it.each(["respond", "stop"])(
    "dispatches the reviewer after %s on a blocked worker",
    async (action) => {
      const worker = await idle();
      await f.call("task.start", { id }, "agent");
      await f.call("agent.prompt", { id, message: "permission" });
      const blocked = (await waitFor("blocked")).run;
      f.moveTo(id, "reviewing");
      await settled(f.engine);
      const target = { id, runId: worker.id };
      await expect(f.call("agent.prompt", { ...target, message: "more" })).rejects.toThrow(
        /no longer owns/,
      );
      await expect(f.call("agent.resume", target)).rejects.toMatchObject({ code: "conflict" });
      if (action === "respond") {
        await f.call("agent.respond", {
          ...target,
          requestId: blocked.permissions[0]?.requestId,
          optionId: "reject",
        });
      } else {
        await f.call("agent.stop", target);
      }
      const reviewer = (await waitFor("idle")).run;
      expect(reviewer.role).toBe("reviewer");
      expect(f.engine.store.tasks.get(id)?.agent?.runId).toBe(reviewer.id);
      expect((await inspect(id, worker.id)).run.permissions).toEqual([]);
    },
  );

  it("uses separate reviewer and worker sessions and never dispatches into a human decision", async () => {
    const worker = await idle();
    await f.call("task.start", { id }, "agent");
    await f.call("agent.prompt", { id, message: "wait" });
    f.moveTo(id, "reviewing");
    await settled(f.engine);
    expect(await f.call("agent.list", { id })).toMatchObject([
      { role: "worker", state: "working" },
    ]);
    await expect(f.call("agent.stop", { id })).rejects.toMatchObject({ code: "not_found" });
    await f.call("agent.interrupt", { id, runId: worker.id });
    const reviewer = (await waitFor("idle")).run;
    expect(reviewer.role).toBe("reviewer");
    expect(reviewer.id).not.toBe(worker.id);
    expect(readFileSync(trace, "utf8").match(/"method":"session\/new"/g)).toHaveLength(2);
    f.moveTo(id, "building");
    await settled(f.engine);
    await vi.waitFor(() => {
      expect(f.engine.store.tasks.get(id)?.agent?.runId).toBe(worker.id);
    });
    expect((await waitFor("idle")).run.id).toBe(worker.id);
    f.engine.store.tasks.update(id, { status: "needs_human" });
    await expect(f.call("agent.resume", { id })).rejects.toMatchObject({ code: "conflict" });
    await expect(f.call("agent.prompt", { id, message: "go" })).rejects.toMatchObject({
      code: "conflict",
    });
  });

  it("keeps a reviewer paused when a manual move leaves review with a handover", async () => {
    await create();
    await f.call("task.start", { id }, "agent");
    f.moveTo(id, "reviewing");
    await settled(f.engine);
    const reviewer = (await waitFor("idle")).run;
    expect(reviewer.role).toBe("reviewer");
    await f.call("task.override", {
      id,
      stage: "building",
      status: "paused",
      handover: "Wait for QA",
    });
    expect((await inspect(id, reviewer.id)).run.state).toBe("paused");
    expect(f.engine.store.handovers.latest(id)?.body.summary).toBe("Wait for QA");
  });

  it("ends a Pi reviewer when a standalone PR reaches human triage", async () => {
    const file = join(import.meta.dirname, "runtimes/fixtures/fake-pi.mjs");
    const command = `"${process.execPath}" "${file}" model "${trace}"`;
    await f.call("settings.set", {
      agents: { "core/review": { runtime: { reviewer: { kind: "pi", command } } } },
    });
    const pr = {
      number: 7,
      url: "https://example.com/pull/7",
      title: "Add cache",
      author: "ann",
      headRef: "main",
      baseRef: "main",
    };
    const task = await f.call<{ id: string }>("task.create", {
      project: "demo",
      kind: "review",
      title: pr.title,
      input: { pr },
    });
    await f.call("agent.start", { id: task.id });
    await waitFor("idle", task.id);
    const brief = await f.call<Brief>("task.start", { id: task.id, role: "reviewer" }, "agent");
    await f.call(
      "review.submit",
      { id: task.id, sessionId: brief.sessionId, verdict: "approve", findings: [] },
      "agent",
    );
    expect(f.engine.store.tasks.get(task.id)?.stage).toBe("triage");
    expect((await inspect(task.id)).run.state).toBe("stopped");
  });

  it("ends a reviewer after changes requested only once its last turn is over", async () => {
    const worker = await idle();
    await f.call("task.start", { id }, "agent");
    f.moveTo(id, "reviewing");
    await settled(f.engine);
    const reviewer = (await waitFor("idle")).run;
    expect(reviewer.role).toBe("reviewer");
    const brief = await f.call<Brief>("task.start", { id, role: "reviewer" }, "agent");
    // review_submit arrives from inside the reviewer's turn, which goes on with task_get.
    await f.call("agent.prompt", { id, message: "wait" });
    const finding = { severity: "blocker", file: "src/a.ts", line: 1, summary: "Broken." };
    const submit = { id, sessionId: brief.sessionId, verdict: "changes-requested" };
    await f.call("review.submit", { ...submit, findings: [finding] }, "agent");
    expect(f.engine.store.tasks.get(id)?.stage).toBe("building");
    expect((await inspect(id, reviewer.id)).run.state).toBe("working");
    expect(f.engine.store.tasks.get(id)?.agent?.runId).toBeUndefined();
    await f.call("agent.interrupt", { id, runId: reviewer.id });
    await vi.waitFor(
      async () => {
        expect((await inspect(id, reviewer.id)).run.state).toBe("stopped");
      },
      { interval: 10, timeout: 5000 },
    );
    expect(managerOf(f.engine).current(id, "reviewer")).toBeUndefined();
    await vi.waitFor(() => {
      expect(f.engine.store.tasks.get(id)?.agent?.runId).toBe(worker.id);
    });
    expect((await waitFor("idle")).run.id).toBe(worker.id);
    // The next round's reviewer is a new run, kept while an approve leaves the task in review.
    f.moveTo(id, "reviewing");
    await settled(f.engine);
    const next = (await waitFor("idle")).run;
    expect(next.id).not.toBe(reviewer.id);
    const second = await f.call<Brief>("task.start", { id, role: "reviewer" }, "agent");
    await f.call(
      "review.submit",
      { id, sessionId: second.sessionId, verdict: "approve", findings: [] },
      "agent",
    );
    expect(f.engine.store.tasks.get(id)?.stage).toBe("reviewing");
    expect((await inspect(id, next.id)).run.state).toBe("idle");
  });

  it("ends a reviewer that went idle before an approve moved the task on", async () => {
    await idle();
    await f.call("task.start", { id }, "agent");
    f.moveTo(id, "reviewing");
    await settled(f.engine);
    const reviewer = (await waitFor("idle")).run;
    const brief = await f.call<Brief>("task.start", { id, role: "reviewer" }, "agent");
    await f.call(
      "review.submit",
      { id, sessionId: brief.sessionId, verdict: "approve", findings: [] },
      "agent",
    );
    expect(f.engine.store.tasks.get(id)?.stage).toBe("pr");
    expect((await inspect(id, reviewer.id)).run.state).toBe("stopped");
    expect(managerOf(f.engine).current(id, "reviewer")).toBeUndefined();
  });

  it("bounds retries of failed launches", async () => {
    await create();
    const created = f.engine.store.events.list({ taskId: id, types: ["task.created"] })[0];
    if (!created) throw new Error("Missing creation event");
    await f.call("settings.set", {
      scheduler: { autoLaunch: true, maxRetries: 1 },
      agents: {
        "core/build": {
          runtime: { worker: { kind: "acp", command: "nonexistent-fctry-acp-executable" } },
        },
      },
    });
    const scheduler = new Scheduler(managerOf(f.engine));
    await scheduler.event(created);
    await scheduler.drain();
    const settledLaunch = () =>
      vi.waitFor(() => {
        expect(managerOf(f.engine).launching(id)).toBe(false);
      });
    await settledLaunch();
    expect(await f.call("agent.list", {})).toMatchObject([{ state: "failed" }]);
    vi.setSystemTime(Date.now() + 10_000);
    await scheduler.drain();
    await settledLaunch();
    vi.setSystemTime(Date.now() + 20_000);
    await scheduler.drain();
    await settledLaunch();
    expect(await f.call("agent.list", {})).toMatchObject([
      { state: "failed" },
      { state: "failed" },
    ]);
    expect(f.engine.store.tasks.get(id)?.stage).toBe("ready");
  });
});
