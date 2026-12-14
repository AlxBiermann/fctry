import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FctryError, NO_HANDOVER_NEXT, boardSchema } from "@fctry/core";
import type { Brief, GateView, Review, Task } from "@fctry/core";
import { escalate } from "../../flow.ts";
import { agentsModule } from "../agents/index.ts";
import { gateModule } from "../gate/index.ts";
import { tasksModule } from "./index.ts";
import { SPEC, fixture, gitIn } from "./test-helpers.ts";
import type { Fixture } from "./test-helpers.ts";

let f: Fixture;

beforeEach(async () => {
  f = await fixture([tasksModule, gateModule, agentsModule]);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await f.cleanup();
});

function task(id: string): Task {
  const row = f.engine.store.tasks.get(id);
  if (row === null) throw new Error(`no task ${id}`);
  return row;
}

/**
 * Holds every guard evaluation until `release`: `entered` settles once a move is checking its
 * guards, the window in which a human's cancel or pause lands.
 */
function holdGuards() {
  const entered = Promise.withResolvers<undefined>();
  const held = Promise.withResolvers<undefined>();
  const real = f.engine.guards.evaluate.bind(f.engine.guards);
  vi.spyOn(f.engine.guards, "evaluate").mockImplementation(async (ids, ctx) => {
    entered.resolve(undefined);
    await held.promise;
    return real(ids, ctx);
  });
  return {
    entered: entered.promise,
    release: () => {
      held.resolve(undefined);
    },
  };
}

async function refusal(promise: Promise<unknown>): Promise<FctryError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(FctryError);
  return error as FctryError;
}

async function buildTask(): Promise<string> {
  await f.call("project.add", { path: f.repo });
  const { id } = await f.call<{ id: string }>("task.create", {
    project: "demo",
    kind: "build",
    title: "Race",
    spec: SPEC,
  });
  return id;
}

const handover = {
  summary: "Stopped by a human",
  done: [],
  next: [],
  openQuestions: [],
  files: [],
};

describe("a move and a human's change at the same time", () => {
  it("does not undo a manual jump while the previous stage's guards are being checked", async () => {
    const id = await buildTask();
    const hold = holdGuards();
    const advancing = f.engine.invoke("task.advance", { id, to: "building" }, "agent");
    await hold.entered;
    await f.call("task.override", { id, stage: "pr" }, "ui");
    hold.release();
    expect((await refusal(advancing)).code).toBe("conflict");
    expect(task(id)).toMatchObject({ stage: "pr", status: "active" });
  });

  it("holds validation across recovery and prepares a worktree on first entry and re-entry", async () => {
    const id = await buildTask();
    mkdirSync(join(f.repo, ".fctry"), { recursive: true });
    writeFileSync(
      join(f.repo, ".fctry", "gate.json"),
      // Only a failed check keeps its output in the report.
      JSON.stringify({ schema: 1, checks: [{ id: "where", run: "pwd -P; exit 1" }] }),
    );
    await f.call("task.override", { id, stage: "validating", status: "needs_human" });
    expect(f.engine.store.gateRuns.latest(id)).toBeNull();
    await f.call("task.override", { id, status: "active" });
    await gateModule.start?.(f.engine);
    expect((await f.call<GateView>("gate.get", { id, wait: true })).run).toBeNull();
    expect(task(id).worktree_path).toBeNull();
    const detail = await f.call<{ humanNext: string }>("task.get", { id });
    expect(task(id).automation_held).toBe(true);
    expect(detail.humanNext).toContain("Automation on hold");
    for (const visit of [1, 2]) {
      await f.call("task.override", { id, stage: "validating", mode: "continue" });
      const result = await f.call<GateView>("gate.get", { id, wait: true });
      expect(result.history).toHaveLength(visit);
      expect(result.run?.changeKey).toBeTypeOf("string");
      expect(result.run?.checks[0]?.lines).toContain(join(`${f.repo}-worktrees`, id));
      await f.call("task.override", { id, status: "done" });
    }
  });

  it("asks for a missing manual worktree instead of running checks in the main checkout", async () => {
    const id = await buildTask();
    await f.call("project.update", { id: "demo", settings: { worktrees: false } });
    await f.call("task.override", { id, stage: "validating", mode: "continue" });
    expect((await f.call<GateView>("gate.get", { id, wait: true })).run).toBeNull();
    expect(task(id).status).toBe("needs_human");
    expect(task(id).needs_human_reason).toContain("Register a worktree");
  });

  it("never reuses a gate from before a manual move, even on an unchanged commit", async () => {
    const id = await buildTask();
    await f.call("task.start", { id }, "agent");
    mkdirSync(join(f.repo, ".fctry"), { recursive: true });
    const config = join(f.repo, ".fctry", "gate.json");
    writeFileSync(config, JSON.stringify({ schema: 1, checks: [{ id: "old", run: "false" }] }));
    await f.call("gate.run", { id });
    const old = await f.call<GateView>("gate.get", { id, wait: true });
    expect(old.run?.green).toBe(false);
    await f.call("task.override", { id, stage: "validating", status: "paused" });
    writeFileSync(config, JSON.stringify({ schema: 1, checks: [{ id: "fresh", run: "true" }] }));
    await f.call("agent.resume", { id });
    const fresh = await f.call<GateView>("gate.get", { id, wait: true });
    expect(fresh.history).toHaveLength(2);
    expect(fresh.run?.changeKey).toBe(old.run?.changeKey);
    expect(fresh.run?.checks[0]).toMatchObject({ id: "fresh", status: "pass" });
  });

  it("keeps a task cancelled while its approval was checked: no build task, no move", async () => {
    await f.call("project.add", { path: f.repo });
    const { id } = await f.call<{ id: string }>("task.create", {
      project: "demo",
      kind: "refine",
      title: "Race",
      spec: SPEC,
    });
    f.moveTo(id, "spec");
    const hold = holdGuards();
    const advancing = f.engine.invoke("task.advance", { id, to: "approved" }, "ui");
    await hold.entered;
    await f.call("task.cancel", { id, note: "Not needed" }, "ui");
    hold.release();
    const error = await refusal(advancing);
    expect(error.code).toBe("conflict");
    expect(error.message).toBe(
      `Task ${id} was cancelled while its move from spec to approved was checked.`,
    );
    expect(task(id)).toMatchObject({ status: "cancelled", stage: "spec", finished_at: null });
    expect(f.engine.store.tasks.list({ kind: "build" })).toEqual([]);
    const moves = f.engine.store.events
      .listByTask(id)
      .filter((event) => event.type === "task.stage_changed" && event.data.to === "approved");
    expect(moves).toEqual([]);
  });

  it("keeps a task paused while its advance was checked", async () => {
    const id = await buildTask();
    await f.call("task.start", { id }, "agent");
    const hold = holdGuards();
    const advancing = f.engine.invoke("task.advance", { id }, "agent");
    await hold.entered;
    await f.call("task.pause", { id, handover }, "ui");
    hold.release();
    const error = await refusal(advancing);
    expect(error.message).toBe(
      `Task ${id} was paused while its move from building to validating was checked.`,
    );
    expect(task(id)).toMatchObject({ status: "paused", stage: "building" });
  });

  it("drops the automatic move after an approval when the task was handed to a human meanwhile", async () => {
    const id = await buildTask();
    await f.call("task.start", { id }, "agent");
    f.moveTo(id, "reviewing");
    const reviewer = await f.call<Brief>("task.start", { id, role: "reviewer" }, "agent");
    const hold = holdGuards();
    const submitting = f.engine.invoke(
      "review.submit",
      { id, sessionId: reviewer.sessionId, verdict: "approve", findings: [] },
      "agent",
    );
    await hold.entered;
    f.engine.store.transaction(() => escalate(f.engine, task(id), "Stopped by hand", "ui"));
    hold.release();
    const review = (await submitting) as Review;
    expect(review.verdict).toBe("approve");
    expect(task(id)).toMatchObject({
      status: "needs_human",
      stage: "reviewing",
      needs_human_reason: "Stopped by hand",
    });
  });
});

describe("continuing without a runtime", () => {
  it.each([
    { kind: "refine", stage: "spec" },
    { kind: "review", stage: "triage" },
  ])("returns $stage to the human without opening an agent session", async ({ kind, stage }) => {
    await f.call("project.add", { path: f.repo });
    const pr = {
      number: 7,
      title: "Cache",
      author: "ann",
      url: "https://example.test/pr/7",
      headRef: "main",
      baseRef: "main",
    };
    const { id } = await f.call<{ id: string }>("task.create", {
      project: "demo",
      kind,
      title: "Decision",
      ...(kind === "review" ? { input: { pr } } : {}),
    });
    f.moveTo(id, stage);
    await f.call("task.pause", { id, handover }, "ui");
    await expect(
      f.call("agent.resume", { id, pausedStage: "validating" }, "ui"),
    ).rejects.toMatchObject({
      code: "conflict",
    });
    expect(task(id).status).toBe("paused");
    expect(await f.call("agent.resume", { id, pausedStage: stage }, "ui")).toBeNull();
    expect(task(id)).toMatchObject({ stage, status: "active" });
    expect(f.engine.store.sessions.listByTask(id)).toEqual([]);
    expect(f.engine.store.agentRuns.list({ id })).toEqual([]);
    expect(f.engine.store.handovers.latest(id)?.consumedAt).toBeNull();
  });

  it("does not give a reopened task the cancelled run's deferred handover", async () => {
    await f.call("project.add", { path: f.repo });
    const { id } = await f.call<{ id: string }>("task.create", {
      project: "demo",
      kind: "refine",
      title: "Discard this plan",
    });
    f.moveTo(id, "spec");
    await f.call("task.pause", { id, handover }, "ui");
    await f.call("agent.resume", { id, pausedStage: "spec" });
    await f.call("task.cancel", { id, note: "Different plan" });
    await f.call("task.reopen", { id });
    expect((await f.call<Brief>("task.start", { id }, "agent")).handover).toBeNull();
    expect(f.engine.store.handovers.latest(id)?.consumedAt).toBeNull();
  });

  it.each(["task.start", "task.continue"])(
    "keeps a red gate's handover for the first real worker via %s",
    async (command) => {
      mkdirSync(join(f.repo, ".fctry"), { recursive: true });
      writeFileSync(
        join(f.repo, ".fctry", "gate.json"),
        JSON.stringify({ schema: 1, checks: [{ id: "lint", run: "exit 1" }] }),
      );
      const id = await buildTask();
      await f.call("task.start", { id }, "agent");
      // No running gate: continuing the system stage must start one.
      f.engine.store.tasks.update(id, { stage: "validating" });
      await f.call("task.pause", { id, handover }, "ui");
      const action = { id, pausedStage: "validating" };
      expect(await f.call("agent.resume", action, "ui")).toBeNull();
      const finished = await f.call<GateView>("gate.get", { id, wait: true }, "agent");
      expect(finished.run?.green).toBe(false);
      expect(task(id)).toMatchObject({ status: "active", stage: "building" });
      expect(f.engine.store.sessions.listOpen(id)).toEqual([]);
      expect(f.engine.store.handovers.latest(id)?.consumedAt).toBeNull();
      const board = boardSchema.parse(await f.call("board.get", { area: "build" }));
      expect(
        board.columns.flatMap((column) => column.cards).find((card) => card.id === id)
          ?.agentAttached,
      ).toBe(false);
      const worker = await f.call<Brief>(command, { id }, "agent");
      expect(worker.handover?.body).toEqual(handover);
      expect(worker.next).not.toContain(NO_HANDOVER_NEXT);
      expect(f.engine.store.handovers.latest(id)?.consumedAt).not.toBeNull();
      await expect(f.call("agent.resume", action, "ui")).rejects.toMatchObject({
        code: "conflict",
      });
      expect(f.engine.store.sessions.get(worker.sessionId)?.endedAt).toBeNull();
      expect((await f.call<Brief>("task.continue", { id }, "agent")).handover).toBeNull();
    },
  );
});

describe("a gate that finishes while its task is paused", () => {
  it.each(["task.continue", "agent.resume"])(
    "applies the completed gate exactly once on %s",
    async (command) => {
      mkdirSync(join(f.repo, ".fctry"), { recursive: true });
      writeFileSync(
        join(f.repo, ".fctry", "gate.json"),
        JSON.stringify({ schema: 1, checks: [{ id: "slow", run: "sleep 1" }] }),
      );
      gitIn(f.repo, "add", ".");
      gitIn(f.repo, "commit", "-q", "-m", "gate");
      const id = await buildTask();
      const brief = await f.call<Brief>("task.start", { id }, "agent");
      const worktree = brief.task.worktree?.path ?? "";
      writeFileSync(join(worktree, "ok.txt"), "ok\n");
      gitIn(worktree, "add", ".");
      gitIn(worktree, "commit", "-q", "-m", "ok");

      await f.call("task.advance", { id }, "agent");
      expect(task(id).stage).toBe("validating");
      await f.call("task.pause", { id, handover }, "ui");
      const finished = await f.call<GateView>("gate.get", { id, wait: true }, "agent");
      expect(finished.run?.green).toBe(true);
      expect(task(id)).toMatchObject({ status: "paused", stage: "validating", red_rounds: 0 });

      expect(await f.call("task.list", {})).toMatchObject([
        { id, status: "paused", stageDriver: "system", agentRole: null },
      ]);
      if (command === "agent.resume") expect(await f.call(command, { id })).toBeNull();
      else await f.call(command, { id }, "agent");
      expect(task(id)).toMatchObject({ status: "active", stage: "reviewing" });
      expect(await f.call("task.list", {})).toMatchObject([
        { id, stageDriver: "agent", agentRole: "reviewer" },
      ]);
      expect(f.engine.store.agentRuns.list({ id })).toEqual([]);
      if (command === "agent.resume") {
        expect(f.engine.store.sessions.listOpen(id)).toEqual([]);
        const review = await f.call<Brief>("task.start", { id }, "agent");
        await expect(
          f.call("agent.resume", { id, pausedStage: "validating" }, "ui"),
        ).rejects.toMatchObject({
          code: "conflict",
        });
        expect(f.engine.store.sessions.get(review.sessionId)?.endedAt).toBeNull();
        expect(f.engine.store.agentRuns.list({ id })).toEqual([]);
      }
      // The finished run was applied, not run again.
      expect(f.engine.store.gateRuns.listByTask(id)).toHaveLength(1);
    },
  );
});
