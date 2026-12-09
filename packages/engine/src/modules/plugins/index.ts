import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  CORE_PLUGIN_ID,
  FctryError,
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
  PluginSummary,
} from "@fctry/core";
import { readManifest } from "../../process-loader.ts";
import type { Engine, EngineModule, Handler } from "../../types.ts";
import { runAction } from "./actions.ts";
import { dirNames, exists, pluginFiles } from "./files.ts";
import { PluginHost, pluginRemovedKey } from "./host.ts";
import type { PluginLocation } from "./host.ts";
import { writeScaffold } from "./scaffold.ts";
import { validatePlugin } from "./validate.ts";

/** The sentence an agent gets when it enables a plugin that needs a human's approval. */
export const APPROVAL_REQUIRED =
  "This plugin runs code in the daemon or changes a process. A human approves it on the Plugins page.";

const hosts = new Map<Engine, PluginHost>();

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
    if (!(await host.checkApproval(record.id))) await host.load(record.id);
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
        files: await pluginFiles(record.path),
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
      await host.checkApproval(id);
      const manifest = await readManifest(record.path);
      if (needsApproval(manifest) && !host.record(id).approved) {
        if (!isHuman(actor)) throw new FctryError("forbidden_actor", APPROVAL_REQUIRED);
        throw new FctryError(
          "conflict",
          `This plugin runs code in the daemon or changes a process. Approve it with "fctry plugin approve ${id}" or on the Plugins page.`,
        );
      }
      enableRecord(engine, id);
      await host.load(id);
      await changed(engine);
      return host.summary(host.record(id));
    });
  }),
  handle("plugin.approve", async ({ id }, { engine }) => {
    const host = hostOf(engine);
    return host.exclusive(async () => {
      const record = host.record(id);
      if (id === CORE_PLUGIN_ID) return host.summary(record);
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
      if (!(await host.checkApproval(id))) await host.load(id);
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
      host.unload(id);
      engine.store.transaction(() => {
        engine.store.plugins.delete(id);
        engine.store.pluginKv.clear(id);
        // Discovery skips this directory until `plugin.add` registers it again; files stay.
        engine.store.meta.set(pluginRemovedKey(id), record.path);
      });
      await changed(engine);
      return { id, removed: true as const };
    });
  }),
  handle("plugin.action", (input, { engine, actor }) => runAction(engine, actor, input)),
];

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
    const host = hostOf(engine);
    await host.exclusive(() => reloadAll(host));
    await changed(engine);
  },
  stop() {
    for (const [engine, host] of hosts) {
      host.stop();
      hosts.delete(engine);
    }
  },
  async onEvent(event, engine) {
    const host = hostOf(engine);
    if (isEventType(event, "project.added") && event.projectId !== null) {
      const projectId = event.projectId;
      await host.exclusive(() => host.discover(projectId));
    } else if (isEventType(event, "project.removed") && event.projectId !== null) {
      const projectId = event.projectId;
      await host.exclusive(async () => {
        const gone = engine.store.plugins.list().filter((record) => record.projectId === projectId);
        for (const record of gone) {
          host.unload(record.id);
          engine.store.plugins.delete(record.id);
          engine.store.pluginKv.clear(record.id);
        }
        if (gone.length > 0) await changed(engine);
      });
    }
    await host.deliver(event);
  },
};
