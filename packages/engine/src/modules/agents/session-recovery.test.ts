import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { AgentRun, CommandOutput } from "@fctry/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tasksModule } from "../tasks/index.ts";
import { fixture, SPEC, type Fixture } from "../tasks/test-helpers.ts";
import { agentsModule } from "./index.ts";

let f: Fixture;
/** The fake agent logs to a file here at startup; without the directory it exits before its handshake. */
let traces: string;
let trace: string;
const id = "B-1";
const agent = join(import.meta.dirname, "runtimes/fixtures/fake-acp.mjs");

function command(flags: string, file = trace) {
  return `"${process.execPath}" "${agent}" ${flags} "${file}"`;
}
function configure(worker: string) {
  return f.call("settings.set", {
    agents: {
      "core/build": {
        runtime: {
          worker: { kind: "acp", command: worker },
          reviewer: { kind: "acp", command: command("load") },
        },
      },
    },
  });
}

beforeEach(async () => {
  f = await fixture([tasksModule, agentsModule]);
  traces = join(f.root, "traces");
  mkdirSync(traces);
  trace = join(traces, "acp.jsonl");
  await f.call("project.add", { path: f.repo });
  await configure(command("load"));
  await f.call("task.create", { project: "demo", kind: "build", title: "Parser", spec: SPEC });
});
afterEach(async () => {
  await f.cleanup();
});

function inspect() {
  return f.call<CommandOutput<"agent.inspect">>("agent.inspect", { id });
}
async function idle() {
  await vi.waitFor(
    async () => {
      expect((await inspect()).run.state).toBe("idle");
    },
    { interval: 10, timeout: 5000 },
  );
  return (await inspect()).run;
}
function runs() {
  return f.call<AgentRun[]>("agent.list", { id });
}
function count(method: string, file = trace) {
  if (!existsSync(file)) return 0;
  return readFileSync(file, "utf8").split(`"method":"${method}"`).length - 1;
}
/** A start whose process exits before the handshake: a failed run without a conversation. */
async function failStart(input: { runId?: string } = {}) {
  rmSync(traces, { recursive: true });
  const before = (await runs()).length;
  await expect(f.call("agent.resume", { id, ...input })).rejects.toMatchObject({
    code: "conflict",
  });
  const after = await runs();
  // A refusal of the chosen run would not have started one.
  expect(after).toHaveLength(before + 1);
  const failed = after[0];
  if (!failed) throw new Error("Missing failed attempt");
  expect(failed).toMatchObject({ state: "failed", attachedAt: null, externalSessionId: null });
  mkdirSync(traces);
  return failed;
}

describe("session recovery", () => {
  it("reopens the latest conversation after starts that failed before attaching", async () => {
    await f.call("agent.start", { id });
    const original = await idle();
    expect(original.capabilities.resume).toBe(true);
    expect(original.attachedAt).not.toBeNull();
    await f.call("agent.stop", { id });

    const failed = await failStart();
    // The original stays resumable by its id, and a failed start can be retried by its own.
    const retried = await failStart({ runId: original.id });
    await f.call("agent.resume", { id, runId: retried.id });
    const resumed = await idle();
    expect(resumed.id).not.toBe(original.id);
    expect(resumed.externalSessionId).toBe(original.externalSessionId);
    expect(count("session/load")).toBe(1);
    expect(count("session/new")).toBe(0);
    await f.call("agent.stop", { id });

    // The resumed conversation replaced the original and the failed starts before it.
    const before = (await runs()).length;
    for (const runId of [original.id, failed.id, retried.id]) {
      await expect(f.call("agent.resume", { id, runId })).rejects.toMatchObject({
        code: "conflict",
        message: expect.stringContaining("latest conversation") as unknown,
      });
    }
    expect(await runs()).toHaveLength(before);
    await f.call("agent.resume", { id });
    expect((await idle()).externalSessionId).toBe(resumed.externalSessionId);
    expect(count("session/load")).toBe(2);
    expect(count("session/new")).toBe(0);
  });

  it("does not revive a conversation that a newer one replaced", async () => {
    await f.call("agent.start", { id });
    const original = await idle();
    await f.call("agent.stop", { id });
    // A newer conversation with a program that cannot reopen it.
    await configure(command("plain"));
    await f.call("agent.resume", { id });
    const newer = await idle();
    expect(newer.capabilities.resume).toBe(false);
    await f.call("agent.stop", { id });
    // Back to the command of the original conversation, after one more failed start.
    await configure(command("load"));
    const failed = await failStart();
    await expect(f.call("agent.resume", { id, runId: original.id })).rejects.toMatchObject({
      code: "conflict",
      message: expect.stringContaining("latest conversation") as unknown,
    });
    await f.call("agent.resume", { id, runId: failed.id });
    expect((await idle()).id).not.toBe(original.id);
    expect(count("session/load")).toBe(0);
    expect(count("session/new")).toBe(1);
  });

  it("reopens only a conversation of the current role", async () => {
    await f.call("agent.start", { id });
    const worker = await idle();
    await f.call("agent.stop", { id });
    // Without a stage event, so no dispatch competes with the explicit launches.
    f.engine.store.tasks.update(id, { stage: "reviewing" });
    await expect(f.call("agent.resume", { id, runId: worker.id })).rejects.toMatchObject({
      code: "conflict",
    });
    await f.call("agent.resume", { id });
    const reviewer = await idle();
    expect(reviewer.role).toBe("reviewer");
    expect(count("session/load")).toBe(0);
    await f.call("agent.stop", { id });

    f.engine.store.tasks.update(id, { stage: "building" });
    await expect(f.call("agent.resume", { id, runId: reviewer.id })).rejects.toMatchObject({
      code: "conflict",
    });
    await f.call("agent.resume", { id, runId: worker.id });
    const resumed = await idle();
    expect(resumed).toMatchObject({ role: "worker", externalSessionId: worker.externalSessionId });
    expect(count("session/load")).toBe(1);
  });

  it("refuses to reuse a live headless run after its command changed", async () => {
    await f.call("agent.start", { id });
    const run = await idle();
    const prompts = count("session/prompt");
    // The same command reuses the live run.
    expect((await f.call<AgentRun>("agent.start", { id, launcher: "continue" })).id).toBe(run.id);
    await idle();
    expect(count("session/prompt")).toBe(prompts + 1);

    const other = join(traces, "other.jsonl");
    await configure(command("load", other));
    await expect(f.call("agent.start", { id, launcher: "continue" })).rejects.toMatchObject({
      code: "conflict",
      message: expect.stringContaining("before changing its command") as unknown,
    });
    expect(count("session/prompt")).toBe(prompts + 1);
    expect((await inspect()).run).toMatchObject({ id: run.id, state: "idle" });

    await f.call("agent.stop", { id });
    const next = await f.call<AgentRun>("agent.start", { id, launcher: "continue" });
    expect(next.id).not.toBe(run.id);
    await idle();
    expect(count("session/prompt", other)).toBe(1);
    expect(count("session/prompt")).toBe(prompts + 1);
  });
});
