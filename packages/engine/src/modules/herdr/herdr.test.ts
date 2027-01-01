import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FctryError } from "@fctry/core";
import type { PluginAgentStart, Task } from "@fctry/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settled } from "../../engine.ts";
import { agentsModule, pollAgents } from "../agents/index.ts";
import { pluginsModule } from "../plugins/index.ts";
import { tasksModule } from "../tasks/index.ts";
import { SPEC, fixture } from "../tasks/test-helpers.ts";
import type { Fixture } from "../tasks/test-helpers.ts";
import { herdrModule, requireHerdr, runHerdrAction, type HerdrClient } from "./index.ts";

/** A canned herdr answer: `result` printed as `{id, result}` on stdout, or `error` on stderr with exit 1. */
type Canned = { result: unknown } | { error: { code: string; message: string } } | { hang: true };

const FAKE = String.raw`
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
const dir = process.env.FAKE_HERDR_DIR;
const args = process.argv.slice(2);
appendFileSync(join(dir, "calls.jsonl"), JSON.stringify(args) + "\n");
const canned = JSON.parse(readFileSync(join(dir, "responses.json"), "utf8"));
const answer = canned[args.slice(0, 3).join(" ")] ?? canned[args.slice(0, 2).join(" ")];
if (answer === undefined) {
  process.stderr.write(JSON.stringify({ id: "cli", error: { code: "unknown", message: "no canned answer for " + args.join(" ") } }));
  process.exit(1);
}
if ("hang" in answer) await new Promise(() => process.stdin.resume());
if ("error" in answer) {
  process.stderr.write(JSON.stringify({ id: "cli", error: answer.error }));
  process.exit(1);
}
process.stdout.write(JSON.stringify({ id: "cli", result: answer.result }));
`;

const NOT_FOUND: Canned = { error: { code: "agent_not_found", message: "agent not found" } };
const CREATED: Canned = {
  result: {
    type: "workspace_created",
    workspace: { workspace_id: "w1" },
    tab: {},
    root_pane: { pane_id: "p1" },
  },
};
function agentInfo(name: string, status: string): Canned {
  return {
    result: {
      type: "agent_info",
      agent: { name, workspace_id: "w9", pane_id: "p9", agent_status: status },
    },
  };
}

let f: Fixture;
let tuiClient: HerdrClient;
let fakeDir: string;
const savedPath = process.env.PATH;

function respond(answers: Record<string, Canned>): void {
  writeFileSync(join(fakeDir, "responses.json"), JSON.stringify(answers));
}

function calls(): string[][] {
  const lines = readFileSync(join(fakeDir, "calls.jsonl"), "utf8").split("\n");
  return lines.filter((line) => line !== "").map((line) => JSON.parse(line) as string[]);
}

function clearCalls(): void {
  writeFileSync(join(fakeDir, "calls.jsonl"), "");
}

function setConfig(enabled: boolean): void {
  writeFileSync(join(f.home, "config.json"), JSON.stringify({ herdr: { enabled } }));
}

async function buildTask(): Promise<Task> {
  await f.call("project.add", { path: f.repo });
  const created = await f.call<{ id: string }>("task.create", {
    project: "demo",
    kind: "build",
    title: "Demo",
    spec: SPEC,
  });
  const task = f.engine.store.tasks.get(created.id);
  if (task === null) throw new Error("task missing");
  return task;
}

function agentEvents(taskId: string) {
  return f.engine.store.events.list({ taskId, types: ["agent.state_changed"] }).map((e) => e.data);
}

beforeEach(async () => {
  f = await fixture([tasksModule, pluginsModule, herdrModule, agentsModule]);
  fakeDir = join(f.root, "fake-herdr");
  mkdirSync(fakeDir);
  writeFileSync(join(fakeDir, "fake.mjs"), FAKE);
  writeFileSync(
    join(fakeDir, "herdr"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(fakeDir, "fake.mjs")}" "$@"\n`,
  );
  chmodSync(join(fakeDir, "herdr"), 0o755);
  clearCalls();
  respond({});
  process.env.FAKE_HERDR_DIR = fakeDir;
  process.env.PATH = `${fakeDir}:${savedPath ?? ""}`;
  setConfig(true);
  await f.call("plugin.approve", { id: "herdr" });
  tuiClient = requireHerdr(f.engine).client("herdr");
});

afterEach(async () => {
  process.env.PATH = savedPath;
  await f.cleanup();
});

describe("herdr.launch", () => {
  it("serves other tasks while recovering a slow terminal and cancels recovery on shutdown", async () => {
    respond({ "agent get fctry-b1-w": { hang: true } });
    const recovering = await fixture([
      tasksModule,
      pluginsModule,
      herdrModule,
      {
        name: "prior-terminal",
        handlers: {},
        async start(engine) {
          await engine.invoke("plugin.approve", { id: "herdr" }, "cli");
          writeFileSync(
            join(engine.home, "config.json"),
            JSON.stringify({ herdr: { enabled: true } }),
          );
          await engine.invoke("project.add", { path: f.repo }, "cli");
          await engine.invoke(
            "task.create",
            {
              project: "demo",
              kind: "build",
              title: "Before restart",
              spec: SPEC,
            },
            "cli",
          );
          engine.store.tasks.update("B-1", {
            agent: {
              label: "Existing",
              harness: "claude",
              herdrName: "fctry-b1-w",
              herdrPane: "p9",
              state: "idle",
            },
          });
        },
      },
      agentsModule,
    ]);
    try {
      await vi.waitFor(() => {
        expect(calls()).toContainEqual(["agent", "get", "fctry-b1-w"]);
      });
      expect(
        await recovering.call("task.create", {
          project: "demo",
          kind: "build",
          title: "During recovery",
          spec: SPEC,
        }),
      ).toMatchObject({ id: "B-2" });
      expect(recovering.engine.store.agentRuns.latest("B-1")?.externalSessionId).toBe("p9");
    } finally {
      const start = Date.now();
      await recovering.cleanup();
      expect(Date.now() - start).toBeLessThan(2000);
    }
  });

  it("creates a workspace, starts the agent and prompts it, then records the herdr fields", async () => {
    const task = await buildTask();
    respond({
      "agent get": NOT_FOUND,
      "workspace create": CREATED,
      "agent start": agentInfo("fctry-b1-w", "idle"),
      "agent prompt": agentInfo("fctry-b1-w", "working"),
    });
    const result = await f.call("herdr.launch", { id: task.id });
    const worktree = join(`${f.repo}-worktrees`, "B-1");
    expect(calls()).toEqual([
      ["agent", "get", "fctry-b1-w"],
      [
        "workspace",
        "create",
        "--cwd",
        worktree,
        "--label",
        "B-1 Demo",
        "--env",
        "FCTRY_ACTOR=agent",
        "--no-focus",
      ],
      ["agent", "start", "fctry-b1-w", "--kind", "claude", "--pane", "p1"],
      ["agent", "prompt", "fctry-b1-w", "/fctry:start B-1"],
    ]);
    expect(result).toEqual({
      name: "fctry-b1-w",
      workspace: "w1",
      pane: "p1",
      prompt: "/fctry:start B-1",
      reused: false,
    });
    const after = f.engine.store.tasks.get(task.id);
    expect(after?.worktree_path).toBe(worktree);
    expect(after?.branch).toBe("fctry/b-1-demo");
    const updates = f.engine.store.events.list({ taskId: task.id, types: ["task.updated"] });
    expect(updates.map((event) => [event.actor, event.data])).toEqual([
      [
        "system",
        {
          fields: ["worktree.path", "worktree.branch", "worktree.baseRef"],
          worktree: [
            { field: "path", from: null, to: worktree },
            { field: "branch", from: null, to: "fctry/b-1-demo" },
            { field: "baseRef", from: null, to: "main" },
          ],
          via: "created",
        },
      ],
    ]);
    expect(after?.agent).toMatchObject({
      harness: "claude",
      herdrName: "fctry-b1-w",
      herdrWorkspace: "w1",
      herdrPane: "p1",
      state: "working",
    });
    expect(agentEvents(task.id)).toEqual([{ name: "fctry-b1-w", from: null, to: "working" }]);
  });

  it("starts the project's harness with its arguments and records its program", async () => {
    const task = await buildTask();
    await f.call("project.update", { id: "demo", harness: `claude --model "opus 4"` });
    respond({
      "agent get": NOT_FOUND,
      "workspace create": CREATED,
      "agent start": agentInfo("fctry-b1-w", "idle"),
      "agent prompt": agentInfo("fctry-b1-w", "working"),
    });
    await f.call("herdr.launch", { id: task.id });
    expect(calls()[2]).toEqual([
      "agent",
      "start",
      "fctry-b1-w",
      "--kind",
      "claude",
      "--pane",
      "p1",
      "--",
      "--model",
      "opus 4",
    ]);
    expect(f.engine.store.tasks.get(task.id)?.agent?.harness).toBe("claude");
    expect(f.engine.store.agentRuns.latest(task.id)).toMatchObject({
      launch: { model: "opus 4", stage: "building" },
      model: null,
    });
  });

  it("starts the harness of the stage's role in the process when the launcher names none", async () => {
    const task = await buildTask();
    await f.call("settings.set", {
      agents: { "core/build": { harness: { worker: "codex -m gpt-5.5" } } },
    });
    await f.call("project.update", {
      id: "demo",
      settings: { agents: { "core/build": { harness: { worker: "claude --model sonnet" } } } },
    });
    respond({
      "agent get": NOT_FOUND,
      "workspace create": CREATED,
      "agent start": agentInfo("fctry-b1-w", "idle"),
      "agent prompt": agentInfo("fctry-b1-w", "working"),
    });
    await f.call("herdr.launch", { id: task.id });
    expect(calls()[2]?.slice(3)).toEqual([
      "--kind",
      "claude",
      "--pane",
      "p1",
      "--",
      "--model",
      "sonnet",
    ]);
  });

  it("only prompts an agent that is already live", async () => {
    const task = await buildTask();
    respond({
      "agent get": agentInfo("fctry-b1-w", "idle"),
      "agent prompt": agentInfo("fctry-b1-w", "working"),
    });
    const result = await f.call("herdr.launch", { id: task.id, launcher: "continue" });
    expect(calls()).toEqual([
      ["agent", "get", "fctry-b1-w"],
      ["agent", "prompt", "fctry-b1-w", "/fctry:continue B-1"],
    ]);
    expect(result).toMatchObject({ workspace: "w9", pane: "p9", reused: true });
  });

  it("holds the only slot after prompting an idle terminal, including on reuse", async () => {
    const { id } = await buildTask();
    await f.call("task.create", { project: "demo", kind: "build", title: "Next", spec: SPEC });
    await f.call("settings.set", { scheduler: { maxConcurrentAgents: 1 } });
    respond({
      "agent get": agentInfo("fctry-b1-w", "idle"),
      "agent prompt": { result: {} },
    });
    for (const launcher of ["start", "continue"]) {
      await f.call("herdr.launch", { id, launcher });
      await expect(f.call("agent.start", { id: "B-2" })).rejects.toMatchObject({
        code: "conflict",
        message: expect.stringContaining("slots") as unknown,
      });
      await pollAgents(f.engine, tuiClient);
      expect(f.engine.store.agentRuns.latest(id)?.state).toBe("idle");
    }
    await f.call("agent.start", { id: "B-2" });
    expect(f.engine.store.agentRuns.latest("B-2")?.state).toBe("working");
  });

  it("holds the only slot through a direct prompt until an idle poll after it", async () => {
    const { id } = await buildTask();
    await f.call("task.create", { project: "demo", kind: "build", title: "Next", spec: SPEC });
    await f.call("settings.set", { scheduler: { maxConcurrentAgents: 1 } });
    respond({
      "agent get": agentInfo("fctry-b1-w", "idle"),
      "agent prompt": { result: {} },
    });
    await f.call("agent.start", { id });
    await pollAgents(f.engine, tuiClient);
    expect(f.engine.store.agentRuns.latest(id)?.state).toBe("idle");

    const original = tuiClient.agent;
    const barrier = Promise.withResolvers<undefined>();
    const agent = vi.spyOn(tuiClient, "agent").mockImplementationOnce(async (name, signal) => {
      await barrier.promise;
      return original(name, signal);
    });
    try {
      const prompting = f.call("agent.prompt", { id, message: "next" });
      // The prompt's pane check is in flight; an idle observation arrives meanwhile.
      await vi.waitFor(() => {
        expect(agent).toHaveBeenCalledTimes(1);
      });
      await pollAgents(f.engine, tuiClient);
      const blocked = { code: "conflict", message: expect.stringContaining("slots") as unknown };
      await expect(f.call("agent.start", { id: "B-2" })).rejects.toMatchObject(blocked);
      barrier.resolve(undefined);
      await prompting;
      expect(calls()).toContainEqual(["agent", "prompt", "fctry-b1-w", "next"]);
      // The idle seen before the prompt landed does not release its turn.
      await expect(f.call("agent.start", { id: "B-2" })).rejects.toMatchObject(blocked);
      await pollAgents(f.engine, tuiClient);
      await f.call("agent.start", { id: "B-2" });
      expect(f.engine.store.agentRuns.latest("B-2")?.state).toBe("working");
    } finally {
      barrier.resolve(undefined);
      agent.mockRestore();
    }
  });

  it("maps herdr's error JSON to herdr_unavailable with herdr's message", async () => {
    const task = await buildTask();
    const down: Canned = { error: { code: "server_not_running", message: "no herdr server" } };
    respond({ "agent get": down, "workspace create": down });
    const error = await f.call("herdr.launch", { id: task.id }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FctryError);
    expect(error).toMatchObject({ code: "herdr_unavailable", message: "no herdr server" });
    expect(f.engine.store.tasks.get(task.id)?.agent?.herdrName).toBeUndefined();
  });

  it("reports a missing herdr binary as herdr_unavailable", async () => {
    const task = await buildTask();
    f.engine.store.tasks.update(task.id, {
      agent: { label: "x", harness: "claude", herdrName: "fctry-b1-w", herdrWorkspace: "w4" },
    });
    process.env.PATH = join(f.root, "empty");
    const error = await f.call("herdr.focus", { id: task.id }).catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: "herdr_unavailable",
      message: "herdr was not found on PATH",
    });
  });

  it("never invokes a client after the plugin is disabled, even with the legacy default on", async () => {
    const { id } = await buildTask();
    await f.call("plugin.disable", { id: "herdr" });
    const denied = { code: "herdr_unavailable", message: "Enable the herdr plugin in Plugins." };
    await expect(f.call("herdr.launch", { id })).rejects.toMatchObject(denied);
    await expect(f.call("herdr.focus", { id })).rejects.toMatchObject(denied);
    await expect(
      runHerdrAction(f.engine, { taskId: id, cwd: f.repo, command: "true" }),
    ).rejects.toMatchObject(denied);
    await expect(f.call("agent.start", { id })).rejects.toMatchObject({ code: "conflict" });
    expect(await f.call("herdr.status", {})).toEqual({
      enabled: false,
      available: false,
      client: "herdr",
      version: null,
    });
    expect(await f.call("settings.get", {})).toMatchObject({
      config: { herdr: { enabled: true } },
      herdrPlugin: false,
      herdr: { available: false },
      herdrApp: { available: false },
    });
    expect(f.engine.store.tasks.get(id)?.worktree_path).toBeNull();
    expect(f.engine.store.agentRuns.latest(id)).toBeNull();
    expect(calls()).toEqual([]);
    await f.call("plugin.enable", { id: "herdr" });
    respond({ "agent get": agentInfo("fctry-b1-w", "idle"), "agent prompt": { result: {} } });
    expect(await f.call("agent.start", { id })).toMatchObject({ runtime: "herdr" });
  });

  it("supports choosing herdr for just one role without making it the default", async () => {
    const { id } = await buildTask();
    setConfig(false);
    await expect(f.call("agent.start", { id })).rejects.toMatchObject({ code: "conflict" });
    expect(calls()).toEqual([]);
    await f.call("settings.set", {
      agents: { "core/build": { runtime: { worker: { kind: "herdr" } } } },
    });
    await f.call("plugin.disable", { id: "herdr" });
    await expect(f.call("agent.start", { id })).rejects.toMatchObject({
      code: "conflict",
      message: "Enable the herdr plugin in Plugins.",
    });
    expect(calls()).toEqual([]);
    await f.call("plugin.enable", { id: "herdr" });
    respond({ "agent get": agentInfo("fctry-b1-w", "idle"), "agent prompt": { result: {} } });
    expect(await f.call("agent.start", { id })).toMatchObject({ runtime: "herdr" });
    expect(calls()).toContainEqual(["agent", "prompt", "fctry-b1-w", "/fctry:start B-1"]);
  });

  it("refuses a launcher prompt with a placeholder that has no value", async () => {
    const task = await buildTask();
    writeFileSync(
      join(f.home, "config.json"),
      JSON.stringify({
        herdr: { enabled: true },
        launchers: [{ id: "ship", title: "Ship", prompt: "ship {pr.url}" }],
      }),
    );
    respond({ "agent get": agentInfo("fctry-b1-w", "idle") });
    const error = await f
      .call("herdr.launch", { id: task.id, launcher: "ship" })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "invalid_input" });
    expect(calls().some((args) => args[1] === "prompt")).toBe(false);
  });
});

describe("managed terminals", () => {
  it("drops a terminal discovered after its plugin was disabled during lookup", async () => {
    const { id } = await buildTask();
    const lookup = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();
    const spy = vi.spyOn(tuiClient, "agent").mockImplementationOnce(async () => {
      lookup.resolve(undefined);
      await release.promise;
      return { workspace: "w9", pane: "p9", state: "working" };
    });
    try {
      const launching = f.call("herdr.launch", { id });
      await Promise.race([lookup.promise, launching]);
      await f.call("plugin.disable", { id: "herdr" });
      release.resolve(undefined);
      await expect(launching).rejects.toMatchObject({ code: "conflict" });
      expect(f.engine.store.agentRuns.latest(id)).toBeNull();
      expect(calls()).toEqual([]);
    } finally {
      release.resolve(undefined);
      spy.mockRestore();
    }
  });

  it("keeps a live terminal reachable until its run is stopped", async () => {
    const { id } = await buildTask();
    respond({
      "agent get": agentInfo("fctry-b1-w", "working"),
      "agent prompt": { result: {} },
      "pane close": { result: {} },
    });
    const { id: runId } = await f.call<{ id: string }>("agent.start", { id });
    for (const command of ["plugin.disable", "plugin.remove", "plugin.reload"]) {
      await expect(f.call(command, { id: "herdr" })).rejects.toMatchObject({
        code: "conflict",
        message: expect.stringContaining("Stop the open agent runs") as unknown,
      });
    }
    expect(requireHerdr(f.engine).client("herdr")).toBe(tuiClient);
    await f.call("agent.stop", { id, runId });
    expect(calls()).toContainEqual(["pane", "close", "p9"]);
    expect(await f.call("plugin.disable", { id: "herdr" })).toMatchObject({ state: "disabled" });
  });

  it("keeps steering separate from launcher placeholders and the reviewer role", async () => {
    const { id } = await buildTask();
    respond({ "agent get": agentInfo("fctry-b1-w", "idle"), "agent prompt": { result: {} } });
    const steering = "reviewer notes: check {pr.url}";
    await f.call("agent.start", { id, steering }, "ui");
    expect(calls()).toContainEqual([
      "agent",
      "prompt",
      "fctry-b1-w",
      `/fctry:start ${id}\n\nUser instructions:\n${steering}`,
    ]);
  });

  it("interrupts and closes only the original pane, without pausing the task", async () => {
    const { id } = await buildTask();
    respond({
      "agent get": agentInfo("fctry-b1-w", "working"),
      "agent prompt": agentInfo("fctry-b1-w", "working"),
      "agent send-keys": { result: {} },
      "pane close": { result: {} },
    });
    const run = await f.call<{ id: string }>("agent.start", { id });
    const target = { id, runId: run.id };
    await f.call("agent.interrupt", target);
    expect(calls()).toContainEqual(["agent", "send-keys", "fctry-b1-w", "esc"]);
    await f.call("agent.stop", target);
    expect(calls()).toContainEqual(["pane", "close", "p9"]);
    expect(f.engine.store.tasks.get(id)?.status).toBe("active");
    expect(f.engine.store.handovers.latest(id)).toBeNull();
  });

  it("keeps a disconnected run, but never stops a different terminal with the same name", async () => {
    const { id } = await buildTask();
    respond({ "agent get": agentInfo("fctry-b1-w", "idle"), "agent prompt": { result: {} } });
    await f.call("agent.start", { id });
    respond({ "agent get": { error: { code: "server_not_running", message: "offline" } } });
    await pollAgents(f.engine, tuiClient);
    expect(f.engine.store.tasks.get(id)?.agent?.state).toBe("unknown");
    respond({
      "agent get": {
        result: { agent: { workspace_id: "w2", pane_id: "p2", agent_status: "idle" } },
      },
    });
    await expect(f.call("agent.stop", { id })).rejects.toMatchObject({ code: "conflict" });
    await pollAgents(f.engine, tuiClient);
    expect(calls().some((args) => args[0] === "pane")).toBe(false);
    expect(await f.call("agent.list", { id })).toMatchObject([{ state: "failed" }]);
  });
});

describe("cancelled starts", () => {
  function start(signal: AbortSignal, beforePrompt?: () => void): PluginAgentStart {
    return {
      cli: ["fctry"],
      projectId: "demo",
      repoPath: f.repo,
      runId: "run",
      stage: "building",
      role: "worker",
      options: { client: "herdr" },
      name: "fctry-b1-w",
      command: ["claude"] as const,
      cwd: f.repo,
      home: f.home,
      taskId: "B-1",
      label: "B-1 Demo",
      prompt: "/fctry:start B-1",
      signal,
      ...(beforePrompt === undefined ? {} : { beforePrompt }),
    };
  }
  const stale = () => {
    throw new FctryError("conflict", "Task B-1 changed during launch.");
  };

  it("closes the workspace it created and prompts nothing when stopped while the agent boots", async () => {
    const { id } = await buildTask();
    respond({
      "agent get": NOT_FOUND,
      "workspace create": CREATED,
      "agent start": { hang: true },
      "workspace close": { result: {} },
    });
    const launching = f.call("herdr.launch", { id }).catch((e: unknown) => e);
    // Worktree preparation and three real CLI processes precede the cancellation point.
    await vi.waitFor(
      () => {
        expect(calls().some((args) => args[1] === "start")).toBe(true);
      },
      { timeout: 10_000 },
    );
    await f.call("agent.stop", { id });
    expect(await launching).toMatchObject({ code: "conflict" });
    expect(calls().slice(2)).toEqual([
      ["agent", "start", "fctry-b1-w", "--kind", "claude", "--pane", "p1"],
      ["workspace", "close", "w1"],
    ]);
    expect(f.engine.store.agentRuns.latest(id)?.state).toBe("stopped");
  });

  it("closes its own workspace without prompting when the start went stale during boot", async () => {
    respond({
      "workspace create": CREATED,
      "agent start": agentInfo("fctry-b1-w", "idle"),
      "workspace close": { result: {} },
    });
    const error = await tuiClient
      .start(start(new AbortController().signal, stale))
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "conflict", message: "Task B-1 changed during launch." });
    expect(calls().map((args) => args.slice(0, 2))).toEqual([
      ["workspace", "create"],
      ["agent", "start"],
      ["workspace", "close"],
    ]);
    expect(calls().at(-1)).toEqual(["workspace", "close", "w1"]);
  });

  it("creates nothing for a start cancelled before it began", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(tuiClient.start(start(controller.signal))).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(calls()).toEqual([]);
  });

  it("neither prompts nor closes a reused terminal for a cancelled or stale start", async () => {
    const live = { workspace: "w9", pane: "p9", state: "idle" as const };
    const controller = new AbortController();
    controller.abort();
    await expect(
      requireHerdr(f.engine).start(
        { ...start(controller.signal), terminal: live },
        () => undefined,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    await expect(
      requireHerdr(f.engine).start(
        { ...start(new AbortController().signal, stale), terminal: live },
        () => undefined,
      ),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(calls()).toEqual([]);
  });
});

describe("herdr.focus and herdr.status", () => {
  it("focuses the workspace of the task's agent", async () => {
    const task = await buildTask();
    f.engine.store.tasks.update(task.id, {
      agent: { label: "x", harness: "claude", herdrName: "fctry-b1-w", herdrWorkspace: "w4" },
    });
    respond({ "workspace focus": { result: { type: "ok" } } });
    expect(await f.call("herdr.focus", { id: task.id })).toEqual({ workspace: "w4" });
    expect(calls()).toEqual([["workspace", "focus", "w4"]]);
  });

  it("keeps explicit herdr requests available when herdr is not the default", async () => {
    const { id } = await buildTask();
    setConfig(false);
    expect(await f.call("herdr.status", {})).toMatchObject({ enabled: true });
    respond({ "agent get": agentInfo("fctry-b1-w", "idle"), "agent prompt": { result: {} } });
    expect(await f.call("herdr.launch", { id })).toMatchObject({ pane: "p9" });
  });
});

describe("poll", () => {
  it("writes the new state and clears the herdr fields when herdr no longer knows the agent", async () => {
    const task = await buildTask();
    f.engine.store.tasks.update(task.id, {
      agent: {
        label: "agent",
        harness: "claude",
        herdrName: "fctry-b1-w",
        herdrWorkspace: "w9",
        herdrPane: "p9",
        state: "idle",
      },
    });
    respond({ "agent get": agentInfo("fctry-b1-w", "idle") });
    await pollAgents(f.engine, tuiClient);
    expect(agentEvents(task.id)).toEqual([]);

    respond({ "agent get": agentInfo("fctry-b1-w", "blocked") });
    await pollAgents(f.engine, tuiClient);
    expect(f.engine.store.tasks.get(task.id)?.agent?.state).toBe("blocked");
    expect(agentEvents(task.id)).toEqual([{ name: "fctry-b1-w", from: "idle", to: "blocked" }]);

    respond({ "agent get": NOT_FOUND });
    await pollAgents(f.engine, tuiClient);
    const last = f.engine.store.tasks.get(task.id)?.agent;
    expect(last).toMatchObject({ label: "agent", harness: "claude", run: { runtime: "herdr" } });
    expect(last?.runId).toBeUndefined();
    expect(last?.state).toBeUndefined();
    expect(last?.herdrName).toBeUndefined();
    expect(last?.herdrPane).toBeUndefined();
    expect(last?.herdrWorkspace).toBeUndefined();
    expect(agentEvents(task.id).at(-1)).toEqual({ name: "fctry-b1-w", from: "blocked", to: null });
  });
});

describe("auto-launch", () => {
  it("launches the reviewer on entering reviewing and prompts the live worker on the way back", async () => {
    const task = await buildTask();
    respond({});
    await f.call("task.start", { id: task.id });
    expect(calls()).toEqual([]);

    respond({
      "agent get": NOT_FOUND,
      "workspace create": CREATED,
      "agent start": agentInfo("fctry-b1-r", "idle"),
      "agent prompt": agentInfo("fctry-b1-r", "working"),
    });
    f.moveTo(task.id, "reviewing");
    await settled(f.engine);
    await vi.waitFor(
      () => {
        expect(f.engine.store.agentRuns.latest(task.id, "reviewer")?.state).toBe("working");
      },
      { timeout: 10_000 },
    );
    const worktree = join(`${f.repo}-worktrees`, "B-1");
    expect(calls()).toEqual([
      ["agent", "get", "fctry-b1-r"],
      [
        "workspace",
        "create",
        "--cwd",
        worktree,
        "--label",
        "B-1 Demo",
        "--env",
        "FCTRY_ACTOR=agent",
        "--no-focus",
      ],
      ["agent", "start", "fctry-b1-r", "--kind", "claude", "--pane", "p1"],
      ["agent", "prompt", "fctry-b1-r", "/fctry:start B-1 reviewer"],
    ]);

    clearCalls();
    respond({
      "agent get fctry-b1-w": agentInfo("fctry-b1-w", "idle"),
      "agent prompt": agentInfo("fctry-b1-w", "working"),
    });
    f.moveTo(task.id, "building");
    await settled(f.engine);
    await vi.waitFor(
      () => {
        expect(f.engine.store.agentRuns.latest(task.id, "worker")?.state).toBe("working");
      },
      { timeout: 10_000 },
    );
    expect(calls()).toEqual([
      ["agent", "get", "fctry-b1-w"],
      ["agent", "prompt", "fctry-b1-w", "/fctry:continue B-1"],
    ]);
  });

  it("does not launch the reviewer when autoLaunch.reviewer is off", async () => {
    const task = await buildTask();
    await f.call("project.update", { id: "demo", settings: { autoLaunch: { reviewer: false } } });
    await f.call("task.start", { id: task.id });
    respond({ "agent get": NOT_FOUND, "workspace create": CREATED });
    f.moveTo(task.id, "reviewing");
    await settled(f.engine);
    expect(calls()).toEqual([]);
  });

  it("starts no worker on the way back without a live one unless autoLaunch.worker is on", async () => {
    const task = await buildTask();
    await f.call("task.start", { id: task.id });
    await f.call("project.update", { id: "demo", settings: { autoLaunch: { reviewer: false } } });
    f.moveTo(task.id, "validating");
    await settled(f.engine);
    clearCalls();
    respond({ "agent get": NOT_FOUND, "workspace create": CREATED });
    f.moveTo(task.id, "building");
    await settled(f.engine);
    await vi.waitFor(() => {
      expect(calls()).toEqual([["agent", "get", "fctry-b1-w"]]);
    });
  });
});

describe("runHerdrAction", () => {
  const command = "gh pr merge 7 --squash";

  it("runs the command in a new workspace, reads its exit code and closes the workspace on 0", async () => {
    respond({
      "workspace create": CREATED,
      "pane run": { result: { type: "ok" } },
      "pane wait-output": { result: { type: "output_matched", matched_line: "fctry-exit:0" } },
      "pane read": {
        result: {
          type: "pane_read",
          read: { text: `$ ${command}; echo fctry-exit:$?\nmerged\nfctry-exit:0\n` },
        },
      },
      "workspace close": { result: { type: "ok" } },
    });
    const result = await runHerdrAction(f.engine, { cwd: f.repo, taskId: "M-3", command });
    expect(calls()).toEqual([
      ["workspace", "create", "--cwd", f.repo, "--label", "fctry action M-3", "--no-focus"],
      ["pane", "run", "p1", `${command}; echo fctry-exit:$?`],
      ["pane", "wait-output", "p1", "--regex", "fctry-exit:[0-9]+", "--timeout", "120000"],
      ["pane", "read", "p1", "--source", "recent-unwrapped", "--lines", "40"],
      ["workspace", "close", "w1"],
    ]);
    expect(result).toEqual({
      exitCode: 0,
      lines: [`$ ${command}; echo fctry-exit:$?`, "merged", "fctry-exit:0"],
      workspace: "w1",
      workspaceOpen: false,
    });
  });

  it("keeps the workspace open when the command fails", async () => {
    respond({
      "workspace create": CREATED,
      "pane run": { result: { type: "ok" } },
      "pane wait-output": { result: { type: "output_matched", matched_line: "fctry-exit:3" } },
      "pane read": {
        result: { type: "pane_read", read: { text: "fctry-exit:0\nfailed\nfctry-exit:3\n" } },
      },
    });
    const result = await runHerdrAction(f.engine, { cwd: f.repo, taskId: "M-3", command });
    expect(result).toMatchObject({ exitCode: 3, workspaceOpen: true });
    expect(calls().some((args) => args.join(" ") === "workspace close w1")).toBe(false);
  });
});
