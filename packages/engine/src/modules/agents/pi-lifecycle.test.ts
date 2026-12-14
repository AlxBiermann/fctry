import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentRun, Brief, CommandOutput } from "@fctry/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tasksModule } from "../tasks/index.ts";
import { fixture, SPEC, type Fixture } from "../tasks/test-helpers.ts";
import { agentsModule } from "./index.ts";

let f: Fixture;
let trace: string;
const id = "B-1";

beforeEach(async () => {
  f = await fixture([tasksModule, agentsModule]);
  trace = join(f.root, "pi trace.jsonl");
  await f.call("project.add", { path: f.repo });
  await f.call("task.create", { project: "demo", kind: "build", title: "Parser", spec: SPEC });
});
afterEach(async () => {
  await f.cleanup();
});

/** Runs the worker as the scripted Pi with these flags. */
async function pi(flags: string) {
  const file = join(import.meta.dirname, "runtimes/fixtures/fake-pi.mjs");
  const command = `"${process.execPath}" "${file}" "${flags}" "${trace}"`;
  await f.call("settings.set", {
    agents: { "core/build": { runtime: { worker: { kind: "pi", command } } } },
  });
}
function inspect() {
  return f.call<CommandOutput<"agent.inspect">>("agent.inspect", { id });
}
async function waitFor(state: AgentRun["state"]) {
  await vi.waitFor(
    async () => {
      expect((await inspect()).run.state).toBe(state);
    },
    { interval: 10, timeout: 5000 },
  );
  return inspect();
}
/** Every command Pi received, in order. */
function received(): Record<string, unknown>[] {
  return readFileSync(trace, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .flatMap((line) => {
      const entry = JSON.parse(line) as { in?: Record<string, unknown> };
      return entry.in === undefined ? [] : [entry.in];
    });
}

describe("Pi lifecycle", () => {
  it("keeps Pi's actual model and thinking level separate from the requested launch settings", async () => {
    await pi("model");
    await f.call("project.update", {
      id: "demo",
      settings: {
        agents: {
          "core/build": { stages: { building: { pi: { model: "other", effort: "high" } } } },
        },
      },
    });
    await f.call("agent.start", { id });
    expect((await waitFor("idle")).run).toMatchObject({
      launch: { stage: "building", model: "other", effort: "high" },
      model: "gpt-5.5",
      effort: "medium",
    });
  });

  it("answers a dialog the first prompt waits on, and attaches only once Pi answered the prompt", async () => {
    await pi("ask-first");
    const starting = f.call<AgentRun>("agent.start", { id });
    const { run } = await waitFor("blocked");
    const requestId = run.permissions[0]?.requestId;
    expect(run.permissions[0]).toMatchObject({
      title: "Trust this project?",
      options: [{ id: "yes" }, { id: "no" }],
    });
    // Pi has not taken the first prompt: no conversation yet, and nothing to send input to.
    expect(run).toMatchObject({ attachedAt: null, externalSessionId: null });
    const attention = { source: "blocked", reason: "Approval requested: Trust this project?" };
    const dashboard = await f.call<CommandOutput<"dashboard.get">>("dashboard.get", {});
    expect(dashboard.needsYou).toMatchObject([{ ...attention, action: "answer", runId: run.id }]);
    const display = { runtime: "pi", role: "worker", approval: true };
    const board = await f.call<CommandOutput<"board.get">>("board.get", { area: "build" });
    expect(board.columns.flatMap((column) => column.cards)).toMatchObject([
      { attention, agent: { runId: run.id, run: display } },
    ]);
    expect(await f.call("task.get", { id })).toMatchObject({
      attention,
      agent: { runId: run.id, run: display },
    });
    await expect(f.call("agent.prompt", { id, message: "hello" })).rejects.toMatchObject({
      code: "conflict",
    });
    expect(received().filter((r) => r.type === "prompt")).toHaveLength(1);

    await f.call("agent.respond", { id, runId: run.id, requestId, optionId: "yes" });
    expect((await starting).id).toBe(run.id);
    const { run: attached, logs } = await waitFor("idle");
    expect(attached.permissions).toEqual([]);
    expect((await f.call<CommandOutput<"dashboard.get">>("dashboard.get", {})).needsYou).toEqual(
      [],
    );
    expect(attached.attachedAt).not.toBeNull();
    expect(attached.externalSessionId).toBe("/sessions/pi-1.jsonl");
    expect(received().filter((r) => r.type === "extension_ui_response")).toEqual([
      { type: "extension_ui_response", id: "d6", confirmed: true },
    ]);
    expect(logs.some((entry) => entry.kind === "message" && entry.text === "trusted true")).toBe(
      true,
    );
    await f.call("agent.prompt", { id, message: "again" });
    await vi.waitFor(
      async () => {
        expect((await inspect()).logs.some((entry) => entry.text === "echo: again")).toBe(true);
      },
      { interval: 10, timeout: 5000 },
    );
  });

  it("keeps the handover turn when declining a dialog settles the run before clear_queue", async () => {
    await pi("");
    await f.call("agent.start", { id });
    await waitFor("idle");
    const brief = await f.call<Brief>("task.start", { id }, "agent");
    await f.call("agent.prompt", { id, message: "dialog" });
    await waitFor("blocked");

    await f.call("agent.pause", { id });
    await vi.waitFor(
      () => {
        expect(
          received().some(
            (r) => r.type === "prompt" && String(r.message).includes("skill://core/pause/"),
          ),
        ).toBe(true);
      },
      { interval: 10, timeout: 5000 },
    );
    const types = received().map((r) => r.type);
    expect(types.slice(types.indexOf("extension_ui_response"))).toEqual([
      "extension_ui_response",
      "clear_queue",
      "prompt",
    ]);
    const { run, logs } = await inspect();
    expect(run).toMatchObject({ state: "pausing", error: null, permissions: [] });
    expect(logs.map((entry) => entry.text)).not.toContain("The turn was interrupted");

    await f.call(
      "task.pause",
      {
        id,
        sessionId: brief.sessionId,
        handover: {
          summary: "Parser started",
          done: [],
          next: ["tests"],
          files: [],
          openQuestions: [],
        },
      },
      "agent",
    );
    const paused = await waitFor("paused");
    expect(paused.run.error).toBeNull();
    expect(f.engine.store.tasks.get(id)?.status).toBe("paused");
  });
});
