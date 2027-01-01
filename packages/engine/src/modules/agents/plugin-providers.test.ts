import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  pluginManifestSchema,
  type AgentRun,
  type AgentsView,
  type CommandOutput,
  type PluginManifest,
} from "@fctry/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostOf, pluginsModule } from "../plugins/index.ts";
import { tasksModule } from "../tasks/index.ts";
import { CORE_PLUGIN_DIR, fixture, SPEC, type Fixture } from "../tasks/test-helpers.ts";
import { agentsModule } from "./index.ts";

let f: Fixture;
const id = "B-1";
const plugin = { id: "local-lab" };
const kind = "plugin/local-lab";
const assignment = (options: Record<string, string> = { profile: "careful" }) => ({
  "core/build": { runtime: { worker: { kind, options } } },
});
const manifest: PluginManifest = {
  ...plugin,
  name: "Local lab",
  schema: 1,
  version: "1.0.0",
  server: "server.mjs",
  agentRuntime: { fields: [{ key: "profile", label: "Profile", required: true }] },
  launchers: [{ id: "start", title: "Check details", prompt: "Check edge cases for {task.id}." }],
  actions: [
    {
      id: "check",
      title: "Check details",
      appliesTo: { process: "core/build", stages: ["ready"] },
      via: "agent",
      run: "start",
    },
  ],
};
const registration = `
export default function register(api) {
  api.agents.register({
    async start(input, emit) {
      input.beforePrompt();
      api.kv.set("starts", (api.kv.get("starts") ?? 0) + 1);
      const { projectId, repoPath, role, stage, cwd, runId, options, sessionId, prompt, cli } = input;
      api.kv.set("context", { projectId, repoPath, role, stage, cwd, runId, options, sessionId, prompt, cli });
      emit({type:"model", model: options.profile});
      emit({type:"state", state:"idle"});
      return {
        sessionId: sessionId ?? "test-session",
        capabilities: { resume:true, streaming:true, steering:false, followUp:false,
          approvals:true, terminalAttach:false, interrupt:true, stop:true },
        async stop() { api.kv.set("stopped",true); },
        async interrupt() { emit({type:"state",state:"idle"}); },
        async prompt(text) {
          emit({type:"log",kind:"message",text});
          emit({type:"permission",permission:{requestId:"q",title:"Proceed?",
            options:[{id:"yes",name:"Once",kind:"allow_once"}]}});
        },
        async respond(requestId,optionId) {
          api.kv.set("reply",{requestId,optionId});
          emit({type:"resolved",requestId});
          emit({type:"state",state:"idle"});
        },
      };
    },
  });
}`;

beforeEach(async () => {
  f = await fixture([tasksModule, pluginsModule, agentsModule]);
  await f.call("project.add", { path: f.repo });
});
afterEach(async () => {
  await f.cleanup();
});

async function install(server = registration, scoped = false) {
  const path = join(f.root, plugin.id);
  mkdirSync(path);
  writeFileSync(join(path, "fctry-plugin.json"), JSON.stringify(manifest));
  writeFileSync(join(path, "server.mjs"), server);
  await f.call("plugin.add", { path, ...(scoped && { project: "demo", scope: "project" }) });
  return path;
}
const catalog = (project?: string) =>
  f.call<AgentsView>("settings.agents", project ? { project } : {});
const task = (spec: string | null = SPEC) =>
  f.call("task.create", { project: "demo", title: "Parser", kind: "build", ...(spec && { spec }) });
const value = (key: string) => f.engine.store.pluginKv.get(plugin.id, key);
const detail = () => f.call<CommandOutput<"task.get">>("task.get", { id });
const action = { plugin: plugin.id, action: "check", task: id };

describe("agent runtime plugins", () => {
  it("only exposes approved providers and never dispatches to a disabled selection", async () => {
    await install();
    const available = (await catalog()).runtimes;
    expect(available).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "t3", enabled: false }),
        expect.objectContaining({ id: "herdr", enabled: false }),
        expect.objectContaining({ id: kind, enabled: false, fields: [] }),
      ]),
    );
    expect((await f.call<CommandOutput<"settings.get">>("settings.get", {})).herdrPlugin).toBe(
      false,
    );
    await expect(f.call("plugin.enable", plugin, "agent")).rejects.toMatchObject({
      code: "forbidden_actor",
    });
    await expect(f.call("settings.set", { agents: assignment() })).rejects.toMatchObject({
      code: "conflict",
    });
    expect(await f.call("plugin.approve", plugin)).toMatchObject({ state: "enabled" });
    expect((await catalog()).runtimes).toContainEqual(
      expect.objectContaining({ id: kind, enabled: true, fields: manifest.agentRuntime?.fields }),
    );
    const invalid: Record<string, string>[] = [{}, { profile: "x", unknown: "y" }];
    for (const options of invalid) {
      await expect(f.call("settings.set", { agents: assignment(options) })).rejects.toMatchObject({
        code: "invalid_input",
      });
    }
    await f.call("settings.set", {
      agents: assignment(),
      scheduler: { autoLaunch: true, maxRetries: 3 },
      herdr: { enabled: true },
    });
    await f.call("plugin.disable", plugin);
    await f.call("settings.set", {
      agents: { "core/build": { ...assignment()["core/build"], guidance: "Brief." } },
    });
    await task();
    expect((await f.call<CommandOutput<"task.list">>("task.list", {}))[0]?.agentRuntime).toBeNull();
    expect((await detail()).actions.some((item) => item.via === "agent")).toBe(false);
    await expect(f.call("agent.start", { id })).rejects.toMatchObject({ code: "conflict" });
    expect(f.engine.store.tasks.get(id)?.worktree_path).toBeNull();
    expect(await f.call("agent.list", {})).toEqual([]);
    await f.call("plugin.enable", plugin);
    expect(value("starts")).toBeUndefined();
    expect((await catalog()).defaults["core/build"]).toMatchObject(assignment()["core/build"]);
  });

  it("uses the exact approved launcher and role, keeps task guards and round-trips a permission", async () => {
    await install();
    await f.call("plugin.approve", plugin);
    await task();
    expect((await detail()).actions.some((item) => item.via === "agent")).toBe(false);
    await f.call("settings.set", { agents: assignment() });
    const item = (await detail()).actions.find((a) => a.plugin === plugin.id);
    expect(item).toMatchObject({
      id: "check",
      via: "agent",
      confirm: true,
      agent: { runtime: kind, role: "worker", projectId: "demo", providerName: "Local lab" },
    });
    await expect(f.call("plugin.action", action, "agent")).rejects.toMatchObject({
      code: "forbidden_actor",
    });
    await expect(f.call("agent.start", { id }, "plugin:local-lab")).rejects.toMatchObject({
      code: "forbidden_actor",
    });
    await expect(
      f.call(
        "plugin.action",
        { ...action, expectedAgent: { role: "worker", runtime: "t3" } },
        "ui",
      ),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      f.call(
        "plugin.action",
        { ...action, expectedAgent: { role: "reviewer", runtime: kind } },
        "ui",
      ),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(value("starts")).toBeUndefined();
    expect(f.engine.store.tasks.get(id)?.worktree_path).toBeNull();
    expect(
      await f.call(
        "plugin.action",
        {
          ...action,
          expectedAgent: { role: "worker", runtime: kind },
          steering: "Only inspect {task.title}.",
        },
        "ui",
      ),
    ).toMatchObject({
      via: "agent",
      exitCode: 0,
    });
    const run = f.engine.store.agentRuns.latest(id);
    expect(run).toMatchObject({
      runtime: kind,
      state: "idle",
      model: "careful",
      externalSessionId: "test-session",
    });
    const target = { id, runId: run?.id };
    expect(value("context")).toMatchObject({
      projectId: "demo",
      repoPath: f.repo,
      role: "worker",
      stage: "building",
      runId: run?.id,
      cwd: f.engine.store.tasks.get(id)?.worktree_path,
      options: { profile: "careful" },
      prompt: "Check edge cases for B-1.\n\nUser instructions:\nOnly inspect {task.title}.",
    });
    expect((await detail()).stage).toBe("ready");
    expect(await f.call("agent.prompt", { ...target, message: "Look again." })).toMatchObject({
      state: "blocked",
    });
    await expect(
      f.call("agent.respond", { ...target, requestId: "stale", optionId: "yes" }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(
      await f.call("agent.respond", { ...target, requestId: "q", optionId: "yes" }),
    ).toMatchObject({ state: "idle" });
    expect(value("reply")).toEqual({ requestId: "q", optionId: "yes" });
    for (const op of ["plugin.disable", "plugin.remove", "plugin.reload", "plugin.approve"])
      await expect(f.call(op, plugin)).rejects.toMatchObject({ code: "conflict" });
    await f.call("plugin.reload", {});
    expect(await f.call("agent.stop", target)).toMatchObject({ state: "stopped" });
    expect(value("stopped")).toBe(true);
    await f.call("plugin.disable", plugin);
    expect(hostOf(f.engine).agentProvider(kind, "demo")).toBeNull();
    await expect(f.call("plugin.action", action, "ui")).rejects.toMatchObject({ code: "conflict" });
    await f.call("plugin.enable", plugin);
    await f.call("agent.resume", target);
    expect(value("context")).toMatchObject({ sessionId: "test-session" });
    expect(value("starts")).toBe(2);
  });

  it("does not bypass an invalid specification or cross a project boundary", async () => {
    await install(registration, true);
    await f.call("plugin.approve", plugin);
    expect((await catalog()).runtimes?.some((runtime) => runtime.id === kind)).toBe(false);
    expect((await catalog("demo")).runtimes?.some((runtime) => runtime.id === kind)).toBe(true);
    expect(hostOf(f.engine).agentProvider(kind, "another")).toBeNull();
    await expect(f.call("settings.set", { agents: assignment() })).rejects.toMatchObject({
      code: "conflict",
    });
    await f.call("project.update", { id: "demo", settings: { agents: assignment() } });
    await task(null);
    await expect(f.call("plugin.action", action, "ui")).rejects.toMatchObject({
      code: "guard_failed",
    });
    expect(value("starts")).toBeUndefined();
  });

  it("uses Pi through an argv preset with the correct actor, home and task", async () => {
    const file = join(import.meta.dirname, "runtimes/fixtures/fake-pi.mjs");
    const trace = join(f.root, "pi plugin.jsonl");
    const command = [process.execPath, file, "model", trace];
    await install(`export default function(api) { api.agents.register({
      configure(input){api.kv.set("seen",input.options.profile);return {kind:"pi",command:${JSON.stringify(command)}};}
    }); }`);
    await f.call("plugin.approve", plugin);
    await f.call("settings.set", { agents: assignment() });
    await task();
    const run = await f.call<AgentRun>("agent.start", { id });
    expect(run.runtime).toBe(kind);
    expect(value("seen")).toBe("careful");
    expect(JSON.stringify(run)).not.toContain(trace);
    await vi.waitFor(
      () => {
        expect(f.engine.store.agentRuns.latest(id)?.state).toBe("idle");
      },
      {
        timeout: 10000,
      },
    );
    const lines = readFileSync(trace, "utf8");
    expect(JSON.parse(lines.split("\n")[0] ?? "{}")).toMatchObject({
      env: { FCTRY_ACTOR: "agent", FCTRY_TASK: id, FCTRY_HOME: f.home },
    });
    expect(lines).toContain("skill://core/start");
    await f.call("agent.stop", { id, runId: run.id });
  });

  it("does not publish failed registrations and invalidates a changed implementation", async () => {
    const path = await install("export default function () {}");
    expect(await f.call("plugin.approve", plugin)).toMatchObject({ state: "error" });
    const server = join(path, "server.mjs");
    writeFileSync(server, registration + "\nthrow new Error('module broken');");
    expect(await f.call("plugin.approve", plugin)).toMatchObject({ state: "error" });
    expect(hostOf(f.engine).agentProvider(kind, "demo")).toBeNull();
    writeFileSync(server, registration);
    await f.call("plugin.approve", plugin);
    expect(hostOf(f.engine).agentProvider(kind, "demo")).not.toBeNull();
    appendFileSync(server, "\n// updated");
    expect(await f.call("plugin.get", plugin)).toMatchObject({ state: "needs_approval" });
    expect(hostOf(f.engine).agentProvider(kind, "demo")).toBeNull();
  });

  it("revokes a live provider on file changes and never replays a session into different code", async () => {
    const path = await install();
    await f.call("plugin.approve", plugin);
    await f.call("settings.set", { agents: assignment() });
    await task();
    const run = await f.call<AgentRun>("agent.start", { id });
    const target = { id, runId: run.id };
    await f.call("agent.prompt", { ...target, message: "Proceed?" });
    expect(await f.call("plugin.enable", plugin)).toMatchObject({ state: "enabled" });
    expect(value("stopped")).toBeUndefined();
    appendFileSync(join(path, "server.mjs"), "\n// new implementation, same version");
    expect(await f.call("plugin.get", plugin)).toMatchObject({ state: "needs_approval" });
    expect(f.engine.store.agentRuns.latest(id)).toMatchObject({ state: "failed", permissions: [] });
    expect(value("stopped")).toBe(true);
    await f.call("plugin.approve", plugin);
    await expect(
      f.call("agent.respond", { ...target, requestId: "q", optionId: "yes" }),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(f.call("agent.resume", target)).rejects.toMatchObject({ code: "conflict" });
    expect(value("starts")).toBe(1);
    await f.call("agent.start", { id, launcher: "core/start" });
    expect(value("starts")).toBe(2);
    expect(value("context")).toHaveProperty(
      "prompt",
      expect.stringContaining("skill://core/start/SKILL.md"),
    );
    expect(value("context")).not.toHaveProperty("sessionId");
  });

  it("keeps malformed transport events out of the run and rejects input while disconnected", async () => {
    await install(
      registration.replace(
        'emit({type:"state", state:"idle"});',
        `
      emit({type:"t3", value:{threadId:"untrusted"}});
      emit({type:"state",state:"stopped"});
      emit({type:"state",state:"unknown"});
    `,
      ),
    );
    await f.call("plugin.approve", plugin);
    await f.call("settings.set", { agents: assignment() });
    await task();
    const run = await f.call<AgentRun>("agent.start", { id });
    expect(run.state).toBe("unknown");
    expect(run.t3).toBeFalsy();
    const detail = await f.call<CommandOutput<"agent.inspect">>("agent.inspect", { id });
    expect(detail.logs.filter((log) => log.kind === "error")).toHaveLength(2);
    await expect(
      f.call("agent.prompt", { id, runId: run.id, message: "Try again." }),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("validates the manifest and the typed, standalone --with agent scaffold", async () => {
    for (const bad of [
      { ...manifest, server: undefined },
      {
        ...manifest,
        agentRuntime: {
          fields: [
            { key: "profile", label: "One" },
            { key: "profile", label: "Two" },
          ],
        },
      },
      { ...manifest, agentRuntime: { fields: [{ key: "constructor", label: "Bad" }] } },
      { ...manifest, launchers: [] },
    ])
      expect(pluginManifestSchema.safeParse(bad).success).toBe(false);
    const tsc = resolve(CORE_PLUGIN_DIR, "../../node_modules/typescript/bin/tsc");
    for (const parts of [["agent"], ["agent", "server", "process"]]) {
      const scaffold = await f.call<CommandOutput<"plugin.scaffold">>("plugin.scaffold", {
        id: parts.length === 1 ? "preset" : "combo",
        with: parts,
      });
      expect(existsSync(join(scaffold.path, "server.mjs"))).toBe(true);
      expect(await f.call("plugin.validate", { path: scaffold.path })).toEqual({
        ok: true,
        problems: [],
      });
      execFileSync(process.execPath, [tsc, "-p", join(scaffold.path, "jsconfig.json")], {
        encoding: "utf8",
      });
      expect(await f.call("plugin.approve", { id: scaffold.id })).toMatchObject({
        state: "enabled",
      });
    }
  });
});
