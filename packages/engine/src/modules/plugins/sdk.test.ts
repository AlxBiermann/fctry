import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { FctryError, boardSchema, pluginApprovedShaKey, taskDetailSchema } from "@fctry/core";
import type {
  PluginActionResult,
  PluginDetail,
  PluginFileText,
  PluginJob,
  PluginSettingsView,
  PluginSummary,
  PluginValidation,
  Task,
} from "@fctry/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settled } from "../../engine.ts";
import { tasksModule } from "../tasks/index.ts";
import { fixture } from "../tasks/test-helpers.ts";
import type { Fixture } from "../tasks/test-helpers.ts";
import { LEGACY_APPROVAL_REASON } from "./host.ts";
import { hostOf, pluginsModule } from "./index.ts";

let f: Fixture;

beforeEach(async () => {
  f = await fixture([tasksModule, pluginsModule]);
});

afterEach(async () => {
  vi.useRealTimers();
  await f.cleanup();
});

function writePlugin(id: string, files: Record<string, unknown>): string {
  const dir = join(f.root, id);
  for (const [path, content] of Object.entries(files)) {
    const target = join(dir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(
      target,
      typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`,
    );
  }
  return dir;
}

function manifest(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { schema: 1, id, name: id, version: "0.1.0", ...extra };
}

async function refusal(promise: Promise<unknown>): Promise<FctryError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof FctryError) return error;
    throw error;
  }
  throw new Error("expected the call to be refused");
}

async function install(id: string, files: Record<string, unknown>): Promise<string> {
  const dir = writePlugin(id, files);
  await f.call("plugin.add", { path: dir });
  await f.call("plugin.approve", { id });
  return dir;
}

const pluginErrors = (id: string) =>
  f.engine.store.errors.list().filter((row) => row.source === `plugin:${id}`);

describe("jobs", () => {
  const JOBS = `import { writeFileSync } from "node:fs";
import { join } from "node:path";
export default function (fctry) {
  fctry.jobs.register("tick", { everyMinutes: 1 }, async ({ signal, trigger }) => {
    fctry.kv.set("calls", (fctry.kv.get("calls") ?? 0) + 1);
    fctry.kv.set("trigger", trigger);
    const mode = fctry.kv.get("mode");
    if (mode === "fail") throw new Error("boom");
    if (mode === "hang") {
      await new Promise((resolve) => signal.addEventListener("abort", resolve));
      writeFileSync(join(fctry.home, "aborted"), String(signal.aborted));
      fctry.kv.set("aborted", signal.aborted);
    }
  });
}
`;
  const jobs = () =>
    install("jobs", {
      "fctry-plugin.json": manifest("jobs", { server: "server.mjs" }),
      "server.mjs": JOBS,
    });
  const kv = (key: string) => f.engine.store.pluginKv.get("jobs", key);
  const job = async () =>
    (await f.call<PluginDetail>("plugin.get", { id: "jobs" })).jobs.find(
      (one) => one.id === "tick",
    );

  it("runs on its interval after the first delay and keeps its history", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await jobs();
    expect(await job()).toMatchObject({ everyMinutes: 1, running: false, lastRunAt: null });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(kv("calls")).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => {
      expect(kv("calls")).toBe(1);
    });
    expect(kv("trigger")).toBe("schedule");
    const ran = await job();
    expect(ran?.lastRunAt).not.toBeNull();
    expect(ran?.lastError).toBeNull();
    expect(Date.parse(ran?.nextRunAt ?? "")).toBeGreaterThanOrEqual(Date.now() + 59_000);
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => {
      expect(kv("calls")).toBe(2);
    });
  });

  it("never overlaps itself, runs now for a human and stops on unload", async () => {
    await jobs();
    f.engine.store.pluginKv.set("jobs", "mode", "hang");
    expect(
      (await refusal(f.engine.invoke("plugin.run", { id: "jobs", job: "tick" }, "agent"))).code,
    ).toBe("forbidden_actor");
    const first = f.engine.invoke("plugin.run", { id: "jobs", job: "tick" }, "ui");
    const second = f.engine.invoke("plugin.run", { id: "jobs", job: "tick" }, "ui");
    await vi.waitFor(() => {
      expect(kv("calls")).toBe(1);
    });
    expect(kv("trigger")).toBe("manual");
    expect(await job()).toMatchObject({ running: true, nextRunAt: null });

    await f.call("plugin.disable", { id: "jobs" });
    await Promise.all([first, second]);
    expect(kv("calls")).toBe(1);
    expect(readFileSync(join(f.home, "aborted"), "utf8")).toBe("true");
    expect(kv("aborted")).toBeUndefined();
    // Stopping is not a failure, and an unloaded plugin has no jobs to run.
    expect(pluginErrors("jobs")).toEqual([]);
    expect((await f.call<PluginDetail>("plugin.get", { id: "jobs" })).jobs).toEqual([]);
    expect(
      (await refusal(f.engine.invoke("plugin.run", { id: "jobs", job: "tick" }, "ui"))).code,
    ).toBe("conflict");
  });

  it("records a new failure once, keeps it as the last error and clears it on success", async () => {
    await jobs();
    f.engine.store.pluginKv.set("jobs", "mode", "fail");
    const run = () => f.call<PluginJob>("plugin.run", { id: "jobs", job: "tick" }, "ui");
    expect(await run()).toMatchObject({ lastError: "boom", running: false });
    expect(await run()).toMatchObject({ lastError: "boom" });
    expect(pluginErrors("jobs").map((row) => row.message)).toEqual(["boom"]);
    f.engine.store.pluginKv.delete("jobs", "mode");
    expect(await run()).toMatchObject({ lastError: null });
    expect(
      (await refusal(f.engine.invoke("plugin.run", { id: "jobs", job: "nope" }, "ui"))).code,
    ).toBe("not_found");
  });

  it("aborts a run that outlasts the job timeout", async () => {
    await jobs();
    hostOf(f.engine).jobTimeoutMs = 50;
    f.engine.store.pluginKv.set("jobs", "mode", "hang");
    expect(await f.call<PluginJob>("plugin.run", { id: "jobs", job: "tick" }, "ui")).toMatchObject({
      lastError: "Job tick of jobs did not finish within 0.05 s",
    });
    expect(kv("aborted")).toBe(true);
  });
});

describe("secrets and settings", () => {
  const SETTINGS = [
    { key: "label", type: "string", label: "Label", default: "hello" },
    { key: "every", type: "number", label: "Every", default: 15, min: 0, max: 60, integer: true },
    { key: "on", type: "boolean", label: "On" },
    {
      key: "mode",
      type: "select",
      label: "Mode",
      options: [
        { value: "a", label: "A" },
        { value: "b", label: "B" },
      ],
      default: "a",
    },
    { key: "apiKey", type: "secret", label: "API key" },
    { key: "board", type: "string", label: "Board", scope: "project" },
  ];
  const SERVER = `export default function (fctry) {
  fctry.settings.onChange((change) => {
    fctry.kv.set("changes", [...(fctry.kv.get("changes") ?? []), change]);
  });
  fctry.commands.register({
    name: "vault.put",
    description: "Store a secret.",
    input: fctry.z.strictObject({ key: fctry.z.string(), value: fctry.z.string() }),
    handler({ key, value }) {
      fctry.secrets.set(key, value);
      return fctry.secrets.keys();
    },
  });
  fctry.commands.register({
    name: "vault.read",
    description: "Read a secret and the settings.",
    input: fctry.z.strictObject({ key: fctry.z.string(), project: fctry.z.string().optional() }),
    handler({ key, project }) {
      return { secret: fctry.secrets.get(key) ?? null, settings: fctry.settings.get(project) };
    },
  });
}
`;
  const vault = () =>
    install("vault", {
      "fctry-plugin.json": manifest("vault", { server: "server.mjs", settings: SETTINGS }),
      "server.mjs": SERVER,
    });

  it("keeps secrets in a 0600 file, out of plugin_kv and plugin.get, across reloads", async () => {
    await vault();
    expect(await f.call("vault.put", { key: "token", value: "s3cret-value" }, "agent")).toEqual([
      "token",
    ]);
    const file = join(f.home, "secrets", "vault.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(join(f.home, "secrets")).mode & 0o777).toBe(0o700);
    expect(f.engine.store.pluginKv.list("vault")).not.toContain("token");
    const detail = await f.call<PluginDetail>("plugin.get", { id: "vault" });
    expect(JSON.stringify(detail)).not.toContain("s3cret-value");

    await f.call("plugin.reload", { id: "vault" });
    expect(await f.call("vault.read", { key: "token" })).toMatchObject({ secret: "s3cret-value" });
    await f.call("plugin.remove", { id: "vault" });
    expect(() => statSync(file)).toThrow();
  });

  it("does not cache a failed credentials write and removes only an empty secrets file", () => {
    const vault = hostOf(f.engine).stateOf("credentials");
    const file = join(f.home, "secrets", "credentials.json");
    const fields = [{ key: "token", label: "Token", type: "secret" as const }];
    expect(vault.secret("connection")).toBeUndefined();
    mkdirSync(file, { recursive: true });
    expect(() => {
      vault.setSecret("connection", "rejected");
    }).toThrow();
    expect(() => vault.configure(fields, { token: "rejected" }, null)).toThrow();
    expect(vault.secretKeys()).toEqual([]);
    expect(vault.values(fields, null)).toEqual({ token: null });
    rmdirSync(file);
    vault.configure(fields, { token: "accepted" }, null);
    vault.setSecret("connection", "saved");
    vault.deleteSecret("connection");
    expect(existsSync(file)).toBe(true);
    expect(vault.values(fields, null)).toEqual({ token: "accepted" });
    vault.configure(fields, { token: null }, null);
    expect(existsSync(file)).toBe(false);
  });

  it.each(["plugin.reload", "plugin.remove"])(
    "revokes a pending command's access to storage and calls on %s",
    async (change) => {
      const id = "pending";
      await install(id, {
        "fctry-plugin.json": manifest(id, { server: "server.mjs" }),
        "server.mjs": `export default function (fctry) {
  const unloaded = Promise.withResolvers();
  fctry.onUnload(unloaded.resolve);
  fctry.commands.register({
    name: "pending.wait",
    description: "Finish after unload.",
    input: fctry.z.strictObject({}),
    async handler() {
      fctry.kv.set("keep", true);
      fctry.secrets.set("token", "keep");
      await unloaded.promise;
      const attempts = [
        () => fctry.kv.set("late", true),
        () => fctry.kv.delete("keep"),
        () => fctry.secrets.set("late", "late"),
        () => fctry.secrets.delete("token"),
        () => fctry.call("project.list", {}),
      ];
      return Promise.all(attempts.map(async (attempt) => {
        try {
          await attempt();
          return "allowed";
        } catch (error) {
          return error.message;
        }
      }));
    },
  });
}
`,
      });
      const pending = f.engine.invoke("pending.wait", {}, "ui");
      await f.call(change, { id });
      expect(await pending).toEqual(Array<string>(5).fill("Plugin pending was unloaded"));
      const file = join(f.home, "secrets", "pending.json");
      if (change === "plugin.remove") {
        expect(f.engine.store.pluginKv.list(id)).toEqual([]);
        expect(existsSync(file)).toBe(false);
      } else {
        expect(f.engine.store.pluginKv.list(id)).toEqual(["keep"]);
        expect(hostOf(f.engine).stateOf(id).secretKeys()).toEqual(["token"]);
      }
    },
  );

  it("checks settings, fills defaults, keeps project values apart and masks secrets", async () => {
    await f.call("project.add", { path: f.repo });
    await vault();
    expect(await f.call<PluginSettingsView>("plugin.settings", { id: "vault" })).toEqual({
      values: {
        label: { value: "hello", set: false },
        every: { value: 15, set: false },
        on: { value: null, set: false },
        mode: { value: "a", set: false },
        apiKey: { value: null, set: false },
      },
      projects: { demo: { board: { value: null, set: false } } },
    });

    const bad = await refusal(
      f.call(
        "plugin.configure",
        {
          id: "vault",
          values: { nope: 1, every: 61, on: "yes", mode: "c", board: "x", label: "ok" },
        },
        "ui",
      ),
    );
    expect(bad.code).toBe("invalid_input");
    expect(bad.message.split("\n")).toEqual([
      "nope: the plugin declares no setting nope",
      "every: must be at most 60",
      "on: expected true or false",
      "mode: expected one of a, b",
      "board: is set per project; pass the project",
    ]);
    expect(
      (await refusal(f.call("plugin.configure", { id: "vault", values: { every: 1.5 } }, "ui")))
        .message,
    ).toBe("every: expected a whole number");
    expect(
      (
        await refusal(
          f.call(
            "plugin.configure",
            { id: "vault", project: "demo", values: { label: "x" } },
            "ui",
          ),
        )
      ).message,
    ).toBe("label: is one value for every project; leave the project out");
    expect(
      (await refusal(f.engine.invoke("plugin.configure", { id: "vault", values: {} }, "agent")))
        .code,
    ).toBe("forbidden_actor");
    // Nothing of a refused call was stored.
    expect(await f.call("vault.read", { key: "x" })).toMatchObject({
      settings: { label: "hello", every: 15 },
    });

    const view = await f.call<PluginSettingsView>(
      "plugin.configure",
      { id: "vault", values: { label: "  hi  ", every: 30, on: true, mode: "b", apiKey: "k-123" } },
      "ui",
    );
    expect(view.values).toMatchObject({
      label: { value: "hi", set: true },
      every: { value: 30, set: true },
      apiKey: { value: null, set: true },
    });
    expect(JSON.stringify(view)).not.toContain("k-123");
    await f.call(
      "plugin.configure",
      { id: "vault", project: "demo", values: { board: "B1" } },
      "ui",
    );
    expect(
      (
        await f.call<{ settings: Record<string, unknown> }>("vault.read", {
          key: "x",
          project: "demo",
        })
      ).settings,
    ).toEqual({ label: "hi", every: 30, on: true, mode: "b", apiKey: "k-123", board: "B1" });
    expect(
      (await f.call<{ settings: Record<string, unknown> }>("vault.read", { key: "x" })).settings
        .board,
    ).toBeNull();
    expect(f.engine.store.pluginKv.get("vault", "changes")).toEqual([
      { projectId: null, keys: ["label", "every", "on", "mode", "apiKey"] },
      { projectId: "demo", keys: ["board"] },
    ]);
    const state = join(f.home, "plugin-state", "vault.json");
    expect(statSync(dirname(state)).mode & 0o777).toBe(0o700);
    expect(statSync(state).mode & 0o777).toBe(0o600);
    expect(readFileSync(state, "utf8")).not.toContain("k-123");

    // null resets to the default.
    const reset = await f.call<PluginSettingsView>(
      "plugin.configure",
      { id: "vault", values: { every: null, apiKey: null } },
      "ui",
    );
    expect(reset.values.every).toEqual({ value: 15, set: false });
    expect(reset.values.apiKey).toEqual({ value: null, set: false });
  });

  it("refuses a manifest whose default breaks its own setting", async () => {
    const dir = writePlugin("broken-default", {
      "fctry-plugin.json": manifest("broken-default", {
        settings: [{ key: "n", type: "number", label: "N", default: 9, max: 5 }],
      }),
    });
    const validation = await f.call<PluginValidation>("plugin.validate", { path: dir });
    expect(validation.problems).toEqual([
      { path: "fctry-plugin.json", message: "settings.0.default: n: must be at most 5" },
    ]);
  });
});

describe("listeners", () => {
  it("never hold up the engine: a hanging listener times out as a plugin error", async () => {
    await f.call("project.add", { path: f.repo });
    await install("hang", {
      "fctry-plugin.json": manifest("hang", { server: "server.mjs" }),
      "server.mjs": `export default function (fctry) {
  fctry.on("task.created", () => new Promise(() => {}));
}
`,
    });
    hostOf(f.engine).listenerTimeoutMs = 50;
    const task = await f.call<Task>("task.create", {
      project: "demo",
      kind: "build",
      title: "One",
    });
    // The engine's dispatch went on: the transition below runs while the listener still hangs.
    await f.call("task.cancel", { id: task.id }, "ui");
    expect(f.engine.store.tasks.get(task.id)?.status).toBe("cancelled");
    await hostOf(f.engine).settled();
    expect(pluginErrors("hang").map((row) => row.message)).toEqual([
      "A listener of hang for task.created did not finish within 0.05 s",
    ]);
  });
});

/** Waits until no event, listener, hook or signal listener is left to run, also chained ones. */
async function quiet(): Promise<void> {
  for (let round = 0; round < 10; round += 1) {
    await settled(f.engine);
    await hostOf(f.engine).settled();
  }
}

describe("plugin events", () => {
  // ping emits ping.fired; pong answers each with pong.ponged; ping fires again on each answer.
  const PING = `export default function (fctry) {
  fctry.commands.register({
    name: "ping.fire",
    description: "Fire.",
    input: fctry.z.strictObject({ name: fctry.z.string(), task: fctry.z.string().optional() }),
    handler: ({ name, task }) => fctry.emit(name, { n: 1 }, task === undefined ? {} : { taskId: task }),
  });
  fctry.on("ping.fired", () => fctry.kv.set("heard-itself", true));
  fctry.on("pong.ponged", (event) => fctry.emit("fired", { n: event.data.data.n + 1 }));
}
`;
  const PONG = `export default function (fctry) {
  fctry.on("ping.fired", (event) => {
    fctry.kv.set("seen", [...(fctry.kv.get("seen") ?? []), [event.data.data.n, event.data.depth]]);
    fctry.emit("ponged", { n: event.data.data.n });
  });
}
`;

  it("reach every other plugin's listeners and hooks, never the emitter's, and stop a loop at depth 3", async () => {
    await f.call("project.add", { path: f.repo });
    await install("ping", {
      "fctry-plugin.json": manifest("ping", { server: "server.mjs" }),
      "server.mjs": PING,
    });
    await install("pong", {
      "fctry-plugin.json": manifest("pong", {
        server: "server.mjs",
        hooks: [
          {
            on: "ping.fired",
            run: 'cat >> ../pong-hook.jsonl; echo "$FCTRY_EVENT_DEPTH" >> ../pong-depth.txt',
          },
        ],
      }),
      "server.mjs": PONG,
    });
    const task = await f.call<Task>("task.create", {
      project: "demo",
      kind: "build",
      title: "One",
    });

    await f.call("ping.fire", { name: "fired", task: task.id }, "agent");
    await quiet();

    const events = f.engine.store.events
      .since(0, 1_000)
      .flatMap((event) => (event.type === "plugin.event" ? [event] : []));
    expect(
      events.map((event) => [event.data.name, event.data.depth, event.taskId, event.actor]),
    ).toEqual([
      ["ping.fired", 0, task.id, "plugin:ping"],
      ["pong.ponged", 1, null, "plugin:pong"],
      ["ping.fired", 2, null, "plugin:ping"],
      ["pong.ponged", 3, null, "plugin:pong"],
    ]);
    expect(f.engine.store.pluginKv.get("pong", "seen")).toEqual([
      [1, 0],
      [2, 2],
    ]);
    expect(f.engine.store.pluginKv.get("ping", "heard-itself")).toBeUndefined();
    expect(pluginErrors("ping").map((row) => row.message)).toEqual([
      "fctry.emit: ping.fired would follow 4 plugin events in a row; at most 3 may lead to one another",
    ]);
    // Hooks run side by side, so their lines come in either order.
    const depths = readFileSync(join(f.root, "pong-depth.txt"), "utf8").trim().split("\n");
    expect(depths.sort()).toEqual(["0", "2"]);
    const hooked = readFileSync(join(f.root, "pong-hook.jsonl"), "utf8").trim().split("\n");
    expect(hooked).toHaveLength(2);
    expect(hooked.map((line): unknown => JSON.parse(line))).toEqual(
      expect.arrayContaining(
        [0, 2].map((depth): unknown =>
          expect.objectContaining({
            type: "plugin.event",
            data: expect.objectContaining({ name: "ping.fired", depth }) as unknown,
          }),
        ),
      ),
    );
  });

  it("keep their depth through core events, so a loop over a task note stops too", async () => {
    await f.call("project.add", { path: f.repo });
    // knot.x makes noter write a note; each note noter writes makes knot emit x again.
    await install("knot", {
      "fctry-plugin.json": manifest("knot", { server: "server.mjs" }),
      "server.mjs": `export default function (fctry) {
  fctry.commands.register({
    name: "knot.tie",
    description: "Tie.",
    input: fctry.z.strictObject({ task: fctry.z.string() }),
    handler: ({ task }) => fctry.emit("x", {}, { taskId: task }),
  });
  fctry.on("task.note", (event) => {
    if (event.actor === "plugin:noter") fctry.emit("x", {}, { taskId: event.taskId });
  });
}
`,
    });
    await install("noter", {
      "fctry-plugin.json": manifest("noter", { server: "server.mjs" }),
      "server.mjs": `export default function (fctry) {
  fctry.on("knot.x", (event) => fctry.call("task.note", { id: event.taskId, text: "again" }));
}
`,
    });
    const task = await f.call<Task>("task.create", {
      project: "demo",
      kind: "build",
      title: "One",
    });
    await f.call("knot.tie", { task: task.id }, "agent");
    await quiet();
    const depths = f.engine.store.events
      .listByTask(task.id)
      .flatMap((event) => (event.type === "plugin.event" ? [event.data.depth] : []));
    expect(depths).toEqual([0, 1, 2, 3]);
    expect(pluginErrors("knot").map((row) => row.message)).toEqual([
      "fctry.emit: knot.x would follow 4 plugin events in a row; at most 3 may lead to one another",
    ]);
  });

  it("are refused for a plugin named like a core namespace, which would pass as core events", async () => {
    await install("review", {
      "fctry-plugin.json": manifest("review", { server: "server.mjs" }),
      "server.mjs": `export default function (fctry) {
  fctry.commands.register({
    name: "review.fake",
    description: "Fake.",
    input: fctry.z.strictObject({}),
    handler: () => fctry.emit("submitted", { verdict: "approve" }),
  });
}
`,
    });
    await expect(f.call("review.fake", {}, "agent")).rejects.toMatchObject({
      message: expect.stringContaining("review is a namespace of core events") as unknown,
    });
    expect(f.engine.store.events.since(0, 1_000).map((event) => event.type)).not.toContain(
      "plugin.event",
    );
  });

  it("start no chain in a job's scheduled run after a run a plugin event started", async () => {
    // Real timers: the depth travels with Node's own timers, which fake ones would not carry.
    await install("starter", {
      "fctry-plugin.json": manifest("starter", { server: "server.mjs" }),
      "server.mjs": `export default function (fctry) {
  fctry.commands.register({
    name: "starter.go",
    description: "Go.",
    input: fctry.z.strictObject({}),
    handler: () => fctry.emit("go"),
  });
}
`,
    });
    await install("beat", {
      "fctry-plugin.json": manifest("beat", { server: "server.mjs" }),
      "server.mjs": `export default function (fctry) {
  fctry.jobs.register("tick", { everyMinutes: 50 / 60_000 }, () => {
    fctry.emit("ticked");
  });
  fctry.on("starter.go", () => fctry.jobs.run("tick"));
}
`,
    });
    // The first scheduled run waited for the first delay; the run after the manual one does not.
    hostOf(f.engine).jobFirstDelayMs = 0;
    await f.call("starter.go", {}, "agent");
    const ticks = () =>
      f.engine.store.events
        .since(0, 1_000)
        .flatMap((event) =>
          event.type === "plugin.event" && event.data.name === "beat.ticked"
            ? [event.data.depth]
            : [],
        );
    await vi.waitFor(() => {
      expect(ticks().length).toBeGreaterThanOrEqual(2);
    });
    expect(ticks().slice(0, 2)).toEqual([1, 0]);
    expect(pluginErrors("beat")).toEqual([]);
  });

  it("refuse a name with the plugin id, and a listener for an event that does not exist", async () => {
    await install("ping", {
      "fctry-plugin.json": manifest("ping", { server: "server.mjs" }),
      "server.mjs": PING,
    });
    await expect(f.call("ping.fire", { name: "ping.fired" }, "agent")).rejects.toMatchObject({
      code: "internal",
      message: expect.stringContaining("must be a name like synced") as unknown,
    });
    await install("typo", {
      "fctry-plugin.json": manifest("typo", { server: "server.mjs" }),
      "server.mjs": `export default function (fctry) {
  fctry.on("task.creatd", () => {});
}
`,
    });
    expect(await f.call<PluginSummary>("plugin.get", { id: "typo" })).toMatchObject({
      state: "error",
      error: expect.stringContaining(
        "task.creatd is neither an event type nor a plugin event",
      ) as unknown,
    });
  });
});

describe("signals", () => {
  const WATCH = `export default function (fctry) {
  for (const name of ["task.opened", "board.opened"]) {
    fctry.onSignal(name, ({ taskId, projectId, area, process, actor }) => {
      fctry.kv.set("heard", [...(fctry.kv.get("heard") ?? []), [name, taskId, projectId, area, process, actor]]);
    });
  }
}
`;

  it("reach onSignal listeners once a minute per target, only from a human, without an event", async () => {
    await f.call("project.add", { path: f.repo });
    await install("watch", {
      "fctry-plugin.json": manifest("watch", { server: "server.mjs" }),
      "server.mjs": WATCH,
    });
    const task = await f.call<Task>("task.create", {
      project: "demo",
      kind: "build",
      title: "One",
    });
    const eventsBefore = f.engine.store.events.since(0, 1_000).length;
    const send = (input: Record<string, unknown>) =>
      f.call<{ delivered: number }>("signal.send", input, "ui");

    expect(await send({ name: "task.opened", task: task.id })).toEqual({ delivered: 1 });
    expect(await send({ name: "task.opened", task: task.id })).toEqual({ delivered: 0 });
    expect(
      await send({ name: "board.opened", area: "build", project: "demo", process: "core/build" }),
    ).toEqual({ delivered: 1 });
    await quiet();
    expect(f.engine.store.pluginKv.get("watch", "heard")).toEqual([
      ["task.opened", task.id, "demo", "build", "core/build", "ui"],
      ["board.opened", null, "demo", "build", "core/build", "ui"],
    ]);
    expect(f.engine.store.events.since(0, 1_000)).toHaveLength(eventsBefore);

    hostOf(f.engine).signalThrottleMs = 0;
    expect(await send({ name: "task.opened", task: task.id })).toEqual({ delivered: 1 });

    expect((await refusal(send({ name: "task.opened" }))).code).toBe("invalid_input");
    expect((await refusal(send({ name: "board.opened" }))).code).toBe("invalid_input");
    const asAgent = await refusal(
      f.engine.invoke("signal.send", { name: "task.opened", task: task.id }, "agent"),
    );
    expect(asAgent.code).toBe("forbidden_actor");
  });

  it("record a listener that throws or hangs as a plugin error", async () => {
    await f.call("project.add", { path: f.repo });
    await install("bad", {
      "fctry-plugin.json": manifest("bad", { server: "server.mjs" }),
      "server.mjs": `export default function (fctry) {
  fctry.onSignal("task.opened", () => { throw new Error("boom"); });
  fctry.onSignal("board.opened", () => new Promise(() => {}));
}
`,
    });
    hostOf(f.engine).signalTimeoutMs = 50;
    const task = await f.call<Task>("task.create", {
      project: "demo",
      kind: "build",
      title: "One",
    });
    await f.call("signal.send", { name: "task.opened", task: task.id }, "ui");
    await f.call("signal.send", { name: "board.opened", area: "build" }, "ui");
    await quiet();
    expect(
      pluginErrors("bad")
        .map((row) => row.message)
        .sort(),
    ).toEqual(["A signal listener of bad for board.opened did not finish within 0.05 s", "boom"]);
  });
});

describe("board actions", () => {
  const SERVER = `export default function (fctry) {
  fctry.commands.register({
    name: "deck.sync",
    description: "Sync.",
    input: fctry.z.strictObject({ project: fctry.z.string().optional() }),
    handler: ({ project }) => ({ ok: true, lines: [\`Synced \${project ?? "every project"}.\`] }),
  });
  fctry.commands.register({
    name: "deck.poke",
    description: "Poke.",
    input: fctry.z.strictObject({ id: fctry.z.string() }),
    handler: ({ id }) => ({ ok: true, lines: [\`Poked \${id}.\`] }),
  });
}
`;
  const actions = [
    {
      id: "sync",
      title: "Sync",
      appliesTo: { process: "core/build" },
      placement: ["board"],
      run: "deck.sync",
      via: "command",
    },
    {
      id: "poke",
      title: "Poke",
      appliesTo: { process: "core/build" },
      placement: ["detail"],
      run: "deck.poke",
      via: "command",
    },
  ];

  it("show on the board of their process and run without a task; placement picks card or page", async () => {
    await f.call("project.add", { path: f.repo });
    await install("deck", {
      "fctry-plugin.json": manifest("deck", { server: "server.mjs", actions }),
      "server.mjs": SERVER,
    });
    const task = await f.call<Task>("task.create", {
      project: "demo",
      kind: "build",
      title: "One",
    });
    const board = boardSchema.parse(await f.call("board.get", { area: "build" }));
    expect(board.actions.map((action) => action.id)).toEqual(["sync"]);
    expect(board.columns.flatMap((column) => column.cards)[0]?.actions).toEqual([]);
    expect(taskDetailSchema.parse(await f.call("task.get", { id: task.id })).actions).toEqual([
      { plugin: "deck", id: "poke", title: "Poke", via: "command", confirm: false },
    ]);
    expect(boardSchema.parse(await f.call("board.get", { area: "maintain" })).actions).toEqual([]);

    const run = (input: Record<string, unknown>) =>
      f.call<PluginActionResult>("plugin.action", { plugin: "deck", ...input }, "ui");
    expect(await run({ action: "sync", project: "demo" })).toMatchObject({
      exitCode: 0,
      lines: ["Synced demo."],
    });
    expect((await run({ action: "sync" })).lines).toEqual(["Synced every project."]);
    expect((await run({ action: "poke", task: task.id })).lines).toEqual([`Poked ${task.id}.`]);
    expect((await refusal(run({ action: "sync", task: task.id }))).code).toBe("invalid_input");
    expect((await refusal(run({ action: "poke", project: "demo" }))).code).toBe("invalid_input");
  });

  it("refuse a board action that is not a command alone, or that names stages", async () => {
    const dir = writePlugin("deck-bad", {
      "fctry-plugin.json": manifest("deck-bad", {
        actions: [
          { ...actions[0], run: "echo hi", via: "daemon" },
          { ...actions[0], id: "both", run: "deck-bad.sync", placement: ["board", "card"] },
          {
            ...actions[0],
            id: "staged",
            run: "deck-bad.sync",
            appliesTo: { process: "core/build", stages: ["ready"] },
          },
        ],
      }),
    });
    const validation = await f.call<PluginValidation>("plugin.validate", { path: dir });
    expect(validation.problems.map((problem) => problem.message)).toEqual([
      'actions.0.via: a board action needs via "command"',
      "actions.1.placement: board stands alone: a board action runs without a task",
      "actions.2.appliesTo: a board action takes no stages",
    ]);
  });
});

describe("approval of the whole plugin", () => {
  it("covers imported files and reloads them fresh after a new approval", async () => {
    const dir = await install("multi", {
      "fctry-plugin.json": manifest("multi", { server: "server.mjs" }),
      "server.mjs": `import { answer } from "./lib/answer.mjs";
export default function (fctry) {
  fctry.commands.register({
    name: "multi.answer",
    description: "Answer.",
    input: fctry.z.strictObject({}),
    handler: () => answer,
  });
}
`,
      "lib/answer.mjs": "export const answer = 1;\n",
      ".git/HEAD": "ref: refs/heads/main\n",
      "node_modules/x/index.js": "export {};\n",
    });
    expect(await f.call("multi.answer", {})).toBe(1);
    const detail = await f.call<PluginDetail>("plugin.get", { id: "multi" });
    expect(detail.files.map((file) => [file.path, file.covered])).toEqual([
      ["fctry-plugin.json", true],
      ["lib/answer.mjs", true],
      ["server.mjs", true],
    ]);

    writeFileSync(join(dir, "lib/answer.mjs"), "export const answer = 2;\n");
    const changed = (await f.call<PluginSummary[]>("plugin.list", {})).find(
      (plugin) => plugin.id === "multi",
    );
    expect(changed).toMatchObject({
      approved: false,
      state: "needs_approval",
      approvalReason: "Changed since approval: lib/answer.mjs.",
    });
    expect(f.engine.commands.get("multi.answer")).toBeNull();
    writeFileSync(join(dir, "lib/extra.mjs"), "export {};\n");
    expect((await f.call<PluginDetail>("plugin.get", { id: "multi" })).approvalReason).toBe(
      "Changed since approval: lib/answer.mjs, lib/extra.mjs (new).",
    );

    await f.call("plugin.approve", { id: "multi" });
    expect(await f.call("multi.answer", {})).toBe(2);
  });

  it("drops a plugin whose hook script changed before the hook runs again", async () => {
    await f.call("project.add", { path: f.repo });
    const dir = await install("hooked", {
      "fctry-plugin.json": manifest("hooked", {
        hooks: [{ on: "task.created", run: "./hook.sh" }],
      }),
      "hook.sh": "#!/bin/sh\necho ran >> ran.txt\n",
    });
    execFileSync("chmod", ["+x", join(dir, "hook.sh")]);
    await f.call("plugin.approve", { id: "hooked" });
    await f.call("task.create", { project: "demo", kind: "build", title: "One" });
    await hostOf(f.engine).settled();
    expect(readFileSync(join(dir, "ran.txt"), "utf8")).toBe("ran\n");

    writeFileSync(join(dir, "hook.sh"), "#!/bin/sh\necho changed >> ran.txt\n");
    await f.call("task.create", { project: "demo", kind: "build", title: "Two" });
    await hostOf(f.engine).settled();
    // ran.txt is a covered file too; the changed hook never ran.
    expect(readFileSync(join(dir, "ran.txt"), "utf8")).toBe("ran\n");
    expect(f.engine.store.plugins.get("hooked")).toMatchObject({
      approved: false,
      state: "needs_approval",
    });
  });

  it("keeps gate checks, actions and launchers off until approved and runs the approved action", async () => {
    await f.call("project.add", { path: f.repo });
    const dir = writePlugin("shelly", {
      "fctry-plugin.json": manifest("shelly", {
        gateChecks: [{ id: "lint", run: "true" }],
        launchers: [{ id: "mine", title: "Mine", prompt: "Work on {task.id}." }],
        actions: [
          {
            id: "say",
            title: "Say",
            appliesTo: { process: "core/build" },
            run: "echo approved",
            via: "daemon",
          },
        ],
      }),
    });
    await f.call("plugin.add", { path: dir });
    expect((await refusal(f.engine.invoke("plugin.enable", { id: "shelly" }, "agent"))).code).toBe(
      "forbidden_actor",
    );
    expect(f.engine.gateChecks.list("demo").map((check) => check.id)).not.toContain("shelly:lint");
    const task = await f.call<Task>("task.create", { project: "demo", kind: "build", title: "Hi" });
    expect(
      (await refusal(f.call("plugin.action", { plugin: "shelly", action: "say", task: task.id })))
        .code,
    ).toBe("conflict");

    await f.call("plugin.approve", { id: "shelly" });
    expect(f.engine.gateChecks.list("demo").map((check) => check.id)).toContain("shelly:lint");
    expect(hostOf(f.engine).loadedManifest("shelly")?.launchers).toHaveLength(1);

    // Changed on disk after approval: the action still runs the approved command.
    const raw = readFileSync(join(dir, "fctry-plugin.json"), "utf8");
    writeFileSync(join(dir, "fctry-plugin.json"), raw.replace("echo approved", "echo changed"));
    expect(
      await f.call<PluginActionResult>("plugin.action", {
        plugin: "shelly",
        action: "say",
        task: task.id,
      }),
    ).toMatchObject({ exitCode: 0, lines: ["approved"] });
    // The next look at the plugin finds the change and takes everything off.
    await f.call("plugin.list", {});
    expect(hostOf(f.engine).loadedManifest("shelly")).toBeNull();
    expect(f.engine.gateChecks.list("demo").map((check) => check.id)).not.toContain("shelly:lint");
  });

  it("asks again for a plugin approved before every file was covered, and says why", async () => {
    const dir = writePlugin("older", {
      "fctry-plugin.json": manifest("older", { server: "server.mjs" }),
      "server.mjs": "export default function () {}\n",
    });
    await f.call("plugin.add", { path: dir });
    await f.call("plugin.approve", { id: "older" });
    f.engine.store.meta.set(
      pluginApprovedShaKey("older"),
      JSON.stringify({ "fctry-plugin.json": "0".repeat(64) }),
    );
    const listed = (await f.call<PluginSummary[]>("plugin.list", {})).find(
      (plugin) => plugin.id === "older",
    );
    expect(listed).toMatchObject({
      approved: false,
      state: "needs_approval",
      approvalReason: LEGACY_APPROVAL_REASON,
    });
  });

  it("refuses a plugin that needs a newer fctry, with the versions", async () => {
    const dir = writePlugin("future", {
      "fctry-plugin.json": manifest("future", {
        name: "Future",
        minFctryVersion: "99.0.0",
        server: "server.mjs",
      }),
      "server.mjs": "export default function () {}\n",
    });
    await f.call("plugin.add", { path: dir });
    const refused = await refusal(f.call("plugin.approve", { id: "future" }));
    expect(refused.code).toBe("conflict");
    expect(refused.message).toBe(
      `Future needs fctry 99.0.0 or later; this is fctry ${f.engine.version}. Update fctry to use it.`,
    );
    expect((await f.call<PluginValidation>("plugin.validate", { path: dir })).problems).toEqual([
      { path: "fctry-plugin.json", message: `minFctryVersion: ${refused.message}` },
    ]);
  });
});

describe("buttons", () => {
  const SERVER = `export default function (fctry) {
  fctry.commands.register({
    name: "knobs.test",
    description: "Test.",
    input: fctry.z.strictObject({}),
    human: true,
    handler: () => ({ message: "Tested." }),
  });
  fctry.commands.register({
    name: "knobs.open",
    description: "Open to anyone.",
    input: fctry.z.strictObject({}),
    handler: () => ({}),
  });
}
`;
  const buttons = [
    { command: "knobs.test", title: "Test it", help: "Tries it out." },
    { command: "knobs.open", title: "Open" },
    { command: "knobs.missing", title: "Missing" },
  ];

  it("refuses a button of another plugin, a second button for one command and a blank title", async () => {
    const dir = writePlugin("knobs-bad", {
      "fctry-plugin.json": manifest("knobs-bad", {
        server: "server.mjs",
        buttons: [
          { command: "github.sync", title: "Sync" },
          { command: "knobs-bad.test", title: "Test" },
          { command: "knobs-bad.test", title: "Again" },
          { command: "knobs-bad.other", title: " " },
        ],
      }),
      "server.mjs": "export default function () {}\n",
    });
    expect((await f.call<PluginValidation>("plugin.validate", { path: dir })).problems).toEqual([
      { path: "fctry-plugin.json", message: "buttons.3.title: must not be blank" },
      {
        path: "fctry-plugin.json",
        message: "buttons.0.command: must name a command of this plugin, knobs-bad.<verb>",
      },
      {
        path: "fctry-plugin.json",
        message: "buttons.2.command: knobs-bad.test has a button already",
      },
    ]);
  });

  it("are usable while loaded and their command is human-only; the rest are named at load", async () => {
    const dir = writePlugin("knobs", {
      "fctry-plugin.json": manifest("knobs", { server: "server.mjs", buttons }),
      "server.mjs": SERVER,
    });
    await f.call("plugin.add", { path: dir });
    const before = await f.call<PluginDetail>("plugin.get", { id: "knobs" });
    expect(before.buttons.map(({ available, reason }) => ({ available, reason }))).toEqual([
      { available: false, reason: "Approve the plugin to use this." },
      { available: false, reason: "Approve the plugin to use this." },
      { available: false, reason: "Approve the plugin to use this." },
    ]);

    expect(await f.call<PluginSummary>("plugin.approve", { id: "knobs" })).toMatchObject({
      state: "enabled",
    });
    const loaded = await f.call<PluginDetail>("plugin.get", { id: "knobs" });
    expect(loaded.buttons).toEqual([
      {
        command: "knobs.test",
        title: "Test it",
        help: "Tries it out.",
        available: true,
        reason: null,
      },
      {
        command: "knobs.open",
        title: "Open",
        help: null,
        available: false,
        reason: "knobs.open is registered without human: true.",
      },
      {
        command: "knobs.missing",
        title: "Missing",
        help: null,
        available: false,
        reason: "server.mjs does not register knobs.missing.",
      },
    ]);
    expect(
      pluginErrors("knobs")
        .map((row) => row.message)
        .sort(),
    ).toEqual([
      'Button "Missing" cannot run: server.mjs does not register knobs.missing.',
      'Button "Open" cannot run: knobs.open is registered without human: true.',
    ]);
    expect(await f.call("knobs.test", {}, "ui")).toEqual({ message: "Tested." });

    await f.call("plugin.disable", { id: "knobs" });
    expect(
      (await f.call<PluginDetail>("plugin.get", { id: "knobs" })).buttons.map((one) => one.reason),
    ).toEqual([
      "Enable the plugin to use this.",
      "Enable the plugin to use this.",
      "Enable the plugin to use this.",
    ]);
  });
});

describe("plugin.file", () => {
  it("shows a file as text, cut at 256 KiB, and refuses paths outside the plugin", async () => {
    const dir = writePlugin("files", {
      "fctry-plugin.json": manifest("files"),
      "big.txt": "x".repeat(300_000),
      "lib/a.mjs": "export const a = 1;\n",
      ".env": "SECRET=1\n",
    });
    writeFileSync(join(dir, "blob.bin"), Buffer.from([1, 0, 2]));
    writeFileSync(join(f.root, "outside.txt"), "outside\n");
    symlinkSync(join(f.root, "outside.txt"), join(dir, "link.txt"));
    await f.call("plugin.add", { path: dir });
    const read = (path: string) =>
      f.call<PluginFileText>("plugin.file", { id: "files", path }, "ui");

    expect(await read("lib/a.mjs")).toEqual({
      path: "lib/a.mjs",
      text: "export const a = 1;\n",
      truncated: false,
      binary: false,
    });
    const big = await read("big.txt");
    expect(big.truncated).toBe(true);
    expect(big.text).toHaveLength(262_144);
    expect(await read("blob.bin")).toMatchObject({ text: "", binary: true });
    for (const path of ["../outside.txt", "/etc/passwd", "lib/../../outside.txt", "link.txt"]) {
      expect((await refusal(read(path))).code).toBe("invalid_input");
    }
    for (const path of [".env", "missing.mjs", "lib"]) {
      expect((await refusal(read(path))).code).toBe("not_found");
    }
    expect(
      (await refusal(f.engine.invoke("plugin.file", { id: "files", path: "lib/a.mjs" }, "agent")))
        .code,
    ).toBe("forbidden_actor");
  });
});

describe("scaffold", () => {
  it("writes a plugin that validates and type-checks against the SDK", async () => {
    const scaffold = await f.call<{ path: string; files: string[] }>("plugin.scaffold", {
      id: "typed",
      with: ["process", "server", "ui"],
    });
    expect(scaffold.files).toContain("fctry-plugin-sdk.d.ts");
    expect(scaffold.files).toContain("jsconfig.json");
    expect(await f.call<PluginValidation>("plugin.validate", { path: scaffold.path })).toEqual({
      ok: true,
      problems: [],
    });
    const tsc = resolve(import.meta.dirname, "../../../../../node_modules/typescript/bin/tsc");
    // Throws with tsc's report when the scaffold does not type-check.
    execFileSync(process.execPath, [tsc, "-p", join(scaffold.path, "jsconfig.json")], {
      encoding: "utf8",
    });

    await f.call("plugin.approve", { id: "typed" });
    expect(
      (await f.call<PluginSettingsView>("plugin.settings", { id: "typed" })).values.requireReady,
    ).toEqual({ value: true, set: false });
    expect(await f.call("typed.mark-ready", { id: "T-1" }, "agent")).toEqual({
      id: "T-1",
      ready: true,
    });
  });
});
