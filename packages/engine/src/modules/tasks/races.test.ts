import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FctryError } from "@fctry/core";
import type { Brief, GateView, Review, Task } from "@fctry/core";
import { escalate } from "../../flow.ts";
import { gateModule } from "../gate/index.ts";
import { tasksModule } from "./index.ts";
import { SPEC, fixture, gitIn } from "./test-helpers.ts";
import type { Fixture } from "./test-helpers.ts";

let f: Fixture;

beforeEach(async () => {
  f = await fixture([tasksModule, gateModule]);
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

describe("a gate that finishes while its task is paused", () => {
  it("leaves the task paused in its stage and applies the run once the task continues", async () => {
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

    await f.call("task.continue", { id }, "agent");
    expect(task(id)).toMatchObject({ status: "active", stage: "reviewing" });
    // The finished run was applied, not run again.
    expect(f.engine.store.gateRuns.listByTask(id)).toHaveLength(1);
  });
});
