import { lstatSync, rmSync } from "node:fs";
import { mkdir, open, realpath } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import {
  CORE_PLUGIN_ID,
  FctryError,
  PLUGIN_FILE_TEXT_CAP_BYTES,
  areaSchema,
  compareVersions,
  isEventType,
  isHuman,
  needsApproval,
  pluginEnabledSeqKey,
} from "@fctry/core";
import type {
  Actor,
  CommandName,
  CommandOutput,
  CommandParsedInput,
  PluginDetail,
  PluginFileText,
  PluginManifest,
  PluginSignal,
  PluginSummary,
} from "@fctry/core";
import { readManifest } from "../../process-loader.ts";
import type { Engine, EngineModule, Handler } from "../../types.ts";
import { runAction } from "./actions.ts";
import { dirNames, exists, isFile, skippedName, snapshotPlugin } from "./files.ts";
import { PluginHost, pluginRemovedKey, tooOld } from "./host.ts";
import type { PluginLocation } from "./host.ts";
import { writeScaffold } from "./scaffold.ts";
import { protectPluginState } from "./state.ts";
import { validatePlugin } from "./validate.ts";

/** The sentence an agent gets when it enables a plugin that needs a human's approval. */
export const APPROVAL_REQUIRED =
  "This plugin runs code or shell commands, or changes a process. A human approves it on the Plugins page.";

const hosts = new WeakMap<Engine, PluginHost>();

/** The plugin host of an engine (created on first use). */
export function hostOf(engine: Engine): PluginHost {
  let host = hosts.get(engine);
  if (host === undefined) {
    host = new PluginHost(engine);
    hosts.set(engine, host);
  }
  return host;
}

interface Ctx {
  actor: Actor;
  engine: Engine;
}

function handle<N extends CommandName>(
  name: N,
  fn: (input: CommandParsedInput<N>, ctx: Ctx) => Promise<CommandOutput<N>>,
): [N, Handler] {
  // `invoke` parsed `input` with `definitions[name].input` before calling the handler.
  return [name, fn as (input: unknown, ctx: Ctx) => unknown];
}

/** Rewrites the skill tree after a plugin change (the `/mcp` route reloads its catalog). */
async function changed(engine: Engine): Promise<void> {
  await engine.skills.rebuild();
}

/** The plugin, with its approval checked against its files first. */
async function current(host: PluginHost, id: string): Promise<PluginSummary> {
  host.record(id);
  if (await host.checkApproval(id)) await changed(host.engine);
  return host.summary(host.record(id));
}

/** Rescans every plugin location, checks every approval and reloads every plugin. */
async function reloadAll(host: PluginHost): Promise<void> {
  await host.discover();
  for (const record of host.inEnableOrder()) {
    if (await host.checkApproval(record.id)) continue;
    if (host.loadedManifest(record.id)?.agentRuntime && host.hasAgentRuns(record.id)) continue;
    await host.load(record.id);
  }
}

/** Where a plugin of `scope` (and `project`) lives: `<home>/plugins` or `<repo>/.fctry/plugins`. */
function scopeRoot(
  engine: Engine,
  scope: "global" | "project" | undefined,
  project: string | undefined,
): { root: string; scope: "global" | "project"; projectId: string | null } {
  if (scope === "project" || (scope === undefined && project !== undefined)) {
    if (project === undefined) {
      throw new FctryError("invalid_input", "project: a project plugin needs a project");
    }
    const found = engine.store.projects.get(project);
    if (found === null) throw new FctryError("not_found", `Project ${project} not found`);
    return {
      root: join(found.repoPath, ".fctry", "plugins"),
      scope: "project",
      projectId: found.id,
    };
  }
  return { root: join(engine.home, "plugins"), scope: "global", projectId: null };
}

/** Only the shipped Sessions plugin owns this index, not its source logs or other home files. */
function removeSessionsIndex(home: string): void {
  const dir = join(home, "sessions");
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const name of ["index.db", "index.db-wal", "index.db-shm", "index.db-journal"]) {
    const file = join(dir, name);
    if (lstatSync(file, { throwIfNoEntry: false })?.isFile()) rmSync(file, { force: true });
  }
}

const handlers = [
  handle("plugin.list", async (_input, { engine }) => {
    const host = hostOf(engine);
    return host.exclusive(async () => {
      const list: PluginSummary[] = [];
      for (const record of engine.store.plugins.list()) {
        list.push(await current(host, record.id));
      }
      return list;
    });
  }),
  handle("plugin.get", async ({ id }, { engine }) => {
    const host = hostOf(engine);
    return host.exclusive(async (): Promise<PluginDetail> => {
      const summary = await current(host, id);
      const record = host.record(id);
      const manifest = await host.manifestOf(record);
      return {
        ...summary,
        manifest,
        files: (await snapshotPlugin(record.path)).files,
        settings: await host.settingsView(record),
        jobs: host.jobs(id),
        buttons: host.buttons(record, manifest),
        processes: manifest === null ? [] : await host.processRefs(record, manifest),
        skills: await dirNames(join(record.path, "skills")),
      };
    });
  }),
  handle("plugin.add", async (input, { engine }) => {
    const host = hostOf(engine);
    const dir = resolve(input.path);
    const target = scopeRoot(engine, input.scope, input.project);
    return host.exclusive(async () => {
      const manifest = await readManifest(dir);
      const existing = engine.store.plugins.get(manifest.id);
      if (existing !== null) {
        throw new FctryError(
          "conflict",
          `Plugin ${manifest.id} already exists at ${existing.path}. Remove it first.`,
        );
      }
      const location: PluginLocation = { dir, scope: target.scope, projectId: target.projectId };
      const record = await host.register(manifest.id, location);
      engine.store.meta.set(pluginRemovedKey(manifest.id), "");
      return host.summary(record);
    });
  }),
  handle("plugin.scaffold", async (input, { engine }) => {
    const host = hostOf(engine);
    const target = scopeRoot(engine, input.scope, input.project);
    const dir = join(target.root, input.id);
    return host.exclusive(async () => {
      if (engine.store.plugins.get(input.id) !== null) {
        throw new FctryError("conflict", `Plugin ${input.id} already exists. Pick another id.`);
      }
      if (await exists(dir)) {
        throw new FctryError("conflict", `${dir} already exists. Pick another id.`);
      }
      await mkdir(dir, { recursive: true });
      const files = await writeScaffold(engine, dir, input.id, input.with ?? []);
      await host.register(input.id, { dir, scope: target.scope, projectId: target.projectId });
      return { id: input.id, path: dir, files };
    });
  }),
  handle("plugin.validate", ({ path }, { engine }) => validatePlugin(engine, path)),
  handle("plugin.enable", async ({ id }, { engine, actor }) => {
    const host = hostOf(engine);
    return host.exclusive(async () => {
      const record = host.record(id);
      if (id === CORE_PLUGIN_ID) return host.summary(record);
      const reloaded = await host.checkApproval(id);
      if (host.loadedManifest(id)?.agentRuntime && host.hasAgentRuns(id))
        return host.summary(host.record(id));
      const manifest = await readManifest(record.path);
      requireVersion(engine, manifest);
      if (host.loadedManifest(id)?.agentRuntime) return host.summary(host.record(id));
      if (needsApproval(manifest) && !host.record(id).approved) {
        if (!isHuman(actor)) throw new FctryError("forbidden_actor", APPROVAL_REQUIRED);
        throw new FctryError(
          "conflict",
          `This plugin runs code or shell commands, or changes a process. Approve it with "fctry plugin approve ${id}" or on the Plugins page.`,
        );
      }
      enableRecord(engine, id);
      // checkApproval already loaded an enabled plugin with its new files.
      if (!(reloaded && record.enabled)) await host.load(id);
      await changed(engine);
      return host.summary(host.record(id));
    });
  }),
  handle("plugin.approve", async ({ id }, { engine }) => {
    const host = hostOf(engine);
    return host.exclusive(async () => {
      const record = host.record(id);
      if (id === CORE_PLUGIN_ID) return host.summary(record);
      host.requireIdleProvider(id);
      requireVersion(engine, await readManifest(record.path));
      await host.approve(id);
      enableRecord(engine, id);
      await host.load(id);
      await changed(engine);
      return host.summary(host.record(id));
    });
  }),
  handle("plugin.disable", async ({ id }, { engine }) => {
    const host = hostOf(engine);
    return host.exclusive(async () => {
      host.record(id);
      if (id === CORE_PLUGIN_ID) {
        throw new FctryError("conflict", "The built-in core plugin is always enabled.");
      }
      host.requireIdleProvider(id);
      engine.store.plugins.update(id, { enabled: false });
      await host.load(id);
      await changed(engine);
      return host.summary(host.record(id));
    });
  }),
  handle("plugin.reload", async ({ id }, { engine }) => {
    const host = hostOf(engine);
    return host.exclusive(async () => {
      if (id === undefined) {
        await reloadAll(host);
        await changed(engine);
        const list: PluginSummary[] = [];
        for (const record of engine.store.plugins.list()) list.push(await host.summary(record));
        return list;
      }
      host.record(id);
      host.requireIdleProvider(id);
      if (!(await host.checkApproval(id))) {
        host.requireIdleProvider(id);
        await host.load(id);
      }
      await changed(engine);
      return [await host.summary(host.record(id))];
    });
  }),
  handle("plugin.remove", async ({ id }, { engine }) => {
    const host = hostOf(engine);
    return host.exclusive(async () => {
      const record = host.record(id);
      if (id === CORE_PLUGIN_ID) {
        throw new FctryError("conflict", "The built-in core plugin cannot be removed.");
      }
      host.requireIdleProvider(id);
      host.unload(id);
      // A connection left by the pre-plugin runtime may never have been migrated.
      if (
        id === "t3" &&
        record.scope === "global" &&
        record.path === join(dirname(engine.corePluginDir), "t3")
      ) {
        rmSync(join(engine.home, "secrets", "t3.connection.json"), { force: true });
      }
      if (
        id === "sessions" &&
        record.scope === "global" &&
        record.path === join(dirname(engine.corePluginDir), "sessions")
      ) {
        removeSessionsIndex(engine.home);
      }
      engine.store.transaction(() => {
        engine.store.plugins.delete(id);
        engine.store.pluginKv.clear(id);
        // Discovery skips this directory until `plugin.add` registers it again; files stay.
        engine.store.meta.set(pluginRemovedKey(id), record.path);
      });
      host.stateOf(id).remove();
      await changed(engine);
      return { id, removed: true as const };
    });
  }),
  handle("plugin.action", (input, { engine, actor }) => runAction(engine, actor, input)),
  handle("signal.send", (input, { engine, actor }) =>
    Promise.resolve({ delivered: hostOf(engine).signal(signalOf(engine, actor, input)) }),
  ),
  handle("plugin.file", async ({ id, path }, { engine }) =>
    readPluginFile(hostOf(engine).record(id).path, path),
  ),
  handle("plugin.settings", async ({ id }, { engine }) => {
    const host = hostOf(engine);
    return host.settingsView(host.record(id));
  }),
  handle("plugin.configure", async ({ id, project, values }, { engine }) => {
    const host = hostOf(engine);
    return host.exclusive(() => host.configure(host.record(id), project ?? null, values));
  }),
  handle("plugin.run", async ({ id, job }, { engine }) => hostOf(engine).runNow(id, job)),
];

/** The signal `signal.send` describes, with the opened task's project, area and process. */
function signalOf(
  engine: Engine,
  actor: Actor,
  input: CommandParsedInput<"signal.send">,
): PluginSignal {
  const base = { name: input.name, ts: new Date().toISOString(), actor };
  if (input.name === "task.opened") {
    if (input.task === undefined) {
      throw new FctryError("invalid_input", "task: task.opened names the opened task");
    }
    const task = engine.store.tasks.get(input.task);
    if (task === null) throw new FctryError("not_found", `Task ${input.task} not found`);
    const area = areaSchema.safeParse(task.kind);
    return {
      ...base,
      taskId: task.id,
      projectId: task.project_id,
      area: area.success ? area.data : null,
      process: task.process_id,
    };
  }
  if (input.area === undefined) {
    throw new FctryError("invalid_input", "area: board.opened names the area of the board");
  }
  if (input.project !== undefined && engine.store.projects.get(input.project) === null) {
    throw new FctryError("not_found", `Project ${input.project} not found`);
  }
  return {
    ...base,
    taskId: null,
    projectId: input.project ?? null,
    area: input.area,
    process: input.process ?? null,
  };
}

/** Refuses a plugin that needs a newer fctry than this one. */
function requireVersion(engine: Engine, manifest: PluginManifest): void {
  if (
    manifest.minFctryVersion !== undefined &&
    compareVersions(engine.version, manifest.minFctryVersion) < 0
  ) {
    throw new FctryError("conflict", tooOld(manifest, engine.version));
  }
}

/**
 * `plugin.file`: one file of the plugin directory as text, cut at `PLUGIN_FILE_TEXT_CAP_BYTES`.
 * A path that leaves the directory (`..`, absolute, or a link pointing out) is refused; a file
 * the plugin's file list leaves out (`node_modules`, dot names) is not found.
 */
export async function readPluginFile(dir: string, path: string): Promise<PluginFileText> {
  const parts = path.split(/[\\/]/);
  if (path.startsWith("/") || parts.includes("..")) {
    throw new FctryError(
      "invalid_input",
      "path: must be a path inside the plugin, like server.mjs",
    );
  }
  if (parts.some((part) => part === "" || skippedName(part))) {
    throw new FctryError("not_found", `The plugin has no file ${path}`);
  }
  const target = join(dir, ...parts);
  if (!(await isFile(target))) throw new FctryError("not_found", `The plugin has no file ${path}`);
  const real = await realpath(target);
  const root = await realpath(dir);
  if (!real.startsWith(`${root}${sep}`)) {
    throw new FctryError("invalid_input", `path: ${path} points outside the plugin`);
  }
  const handle = await open(real, "r");
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, PLUGIN_FILE_TEXT_CAP_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, 0);
    if (buffer.includes(0)) return { path, text: "", truncated: false, binary: true };
    return {
      path,
      text: buffer.toString("utf8"),
      truncated: size > PLUGIN_FILE_TEXT_CAP_BYTES,
      binary: false,
    };
  } finally {
    await handle.close();
  }
}

/** Marks a plugin enabled and takes the next enable sequence number (patch order). */
function enableRecord(engine: Engine, id: string): void {
  engine.store.transaction(() => {
    const record = engine.store.plugins.get(id);
    if (record === null || record.enabled) return;
    // `counter:plugin-enable` (PLUGIN_ENABLE_COUNTER_KEY) orders patch application.
    const seq = engine.store.meta.nextCounter("plugin-enable");
    engine.store.meta.set(pluginEnabledSeqKey(id), String(seq));
    engine.store.plugins.update(id, { enabled: true });
  });
}

/**
 * Plugins: discovery in the home, in registered directories and in each project's
 * `.fctry/plugins`; validation and scaffolding; approval; loading processes, patches, gate
 * checks, server modules and hooks; and plugin actions.
 */
export const pluginsModule: EngineModule = {
  name: "plugins",
  handlers: Object.fromEntries(handlers),
  async start(engine) {
    protectPluginState(engine.home);
    const host = hostOf(engine);
    await host.exclusive(() => reloadAll(host));
    await changed(engine);
  },
  stop(engine) {
    hosts.get(engine)?.stop();
    hosts.delete(engine);
  },
  async onEvent(event, engine) {
    const host = hostOf(engine);
    if (isEventType(event, "project.added") && event.projectId !== null) {
      const projectId = event.projectId;
      await host.exclusive(() => host.discover(projectId));
    } else if (isEventType(event, "project.removed") && event.projectId !== null) {
      const projectId = event.projectId;
      await host.exclusive(async () => {
        // Global plugins can hold project-specific grants even while disabled.
        const plugins = engine.store.plugins.list();
        for (const record of plugins) {
          if (record.projectId === null) host.stateOf(record.id).forgetProject(projectId);
        }
        const gone = plugins.filter((record) => record.projectId === projectId);
        for (const record of gone) {
          host.unload(record.id);
          engine.store.plugins.delete(record.id);
          engine.store.pluginKv.clear(record.id);
          host.stateOf(record.id).remove();
        }
        if (gone.length > 0) await changed(engine);
      });
    }
    // Plugin listeners and hooks run beside the engine's dispatch, never on it.
    host.deliver(event);
  },
};
