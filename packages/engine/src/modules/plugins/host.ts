import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { Script, constants as vmConstants } from "node:vm";
import {
  CORE_PLUGIN_ID,
  FctryError,
  PLUGIN_HOOK_TIMEOUT_MS,
  PLUGIN_MANIFEST_FILE,
  SLUG_PATTERN,
  formatRef,
  needsApproval,
  pluginActor,
  pluginApprovedShaKey,
  pluginEnabledSeqKey,
  qualifiedId,
} from "@fctry/core";
import type {
  EventType,
  FactoryEvent,
  PluginHook,
  PluginManifest,
  PluginRecord,
  PluginScope,
  PluginServerApi,
  PluginServerModule,
  PluginState,
  PluginSummary,
} from "@fctry/core";
import { z } from "zod";
import * as zodV4 from "zod/v4";
import { recordError } from "../../engine.ts";
import { readManifest, readPluginProcesses } from "../../process-loader.ts";
import type { Engine } from "../../types.ts";
import { approvalHashes, dirNames, isFile, lastLines, readHomeConfig } from "./files.ts";

function errorMessage(error: unknown): string {
  if (error instanceof FctryError && error.reasons !== undefined && error.reasons.length > 0) {
    return `${error.message}: ${error.reasons.join("; ")}`;
  }
  return error instanceof Error ? error.message : String(error);
}

interface Listener {
  type: EventType | "*";
  fn: (event: FactoryEvent) => void | Promise<void>;
}

/** What a loaded plugin holds besides its registry entries. */
interface Loaded {
  pluginId: string;
  projectId: string | null;
  dir: string;
  hooks: PluginHook[];
  listeners: Listener[];
  /** Cleared on unload, so a stale API object cannot register any more. */
  active: { value: boolean };
  /** The plugin's `onUnload` functions. */
  disposers: (() => void)[];
}

/** The scope a discovered or added plugin directory gets. */
export interface PluginLocation {
  dir: string;
  scope: Exclude<PluginScope, "builtin">;
  projectId: string | null;
}

/** How long a plugin's `server.mjs` default export may take to register. */
export const SERVER_LOAD_TIMEOUT_MS = 10_000;

/** The `meta` key holding the directory of a plugin removed with `plugin.remove` (a tombstone). */
export function pluginRemovedKey(pluginId: string): string {
  return `plugin:${pluginId}:removed`;
}

/**
 * Node's own `import()`. Bundlers and Vite's SSR module runner rewrite an `import()` written in
 * the source, which then cannot load a plugin file from outside the app. A script compiled at
 * runtime with Node's default loader keeps the native one (a plain `new Function` gets no import
 * callback inside a module runner).
 */
const nativeImport = new Script("(url) => import(url)", {
  importModuleDynamically: vmConstants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
}).runInThisContext() as (url: string) => Promise<{ default?: unknown }>;

/**
 * Loads, unloads and tracks the plugins of one engine. Every change goes through `exclusive`,
 * so two calls never load the same plugin at once.
 */
export class PluginHost {
  private readonly loaded = new Map<string, Loaded>();
  private readonly hookRuns = new Set<Promise<void>>();
  private readonly hookChildren = new Set<ChildProcess>();
  private queue: Promise<unknown> = Promise.resolve();
  /** `SERVER_LOAD_TIMEOUT_MS`; tests shorten it. */
  serverLoadTimeoutMs = SERVER_LOAD_TIMEOUT_MS;

  readonly engine: Engine;

  constructor(engine: Engine) {
    this.engine = engine;
  }

  /** Runs `fn` after every earlier change finished. */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  // -------------------------------------------------------------------------------------------
  // Records
  // -------------------------------------------------------------------------------------------

  record(id: string): PluginRecord {
    const record = this.engine.store.plugins.get(id);
    if (record === null) throw new FctryError("not_found", `Plugin ${id} not found`);
    return record;
  }

  async manifestOf(record: PluginRecord): Promise<PluginManifest | null> {
    try {
      return await readManifest(record.path);
    } catch {
      return null;
    }
  }

  async summary(record: PluginRecord): Promise<PluginSummary> {
    const manifest = await this.manifestOf(record);
    return {
      ...record,
      name: manifest?.name ?? record.id,
      description: manifest?.description ?? null,
      needsApproval: manifest === null ? false : needsApproval(manifest),
    };
  }

  /** The state a plugin that loads without error is in. */
  private restingState(record: PluginRecord, manifest: PluginManifest): PluginState {
    if (needsApproval(manifest) && !record.approved) return "needs_approval";
    return record.enabled ? "enabled" : "disabled";
  }

  /** Puts a plugin in state `error` with `error`'s message and emits `plugin.error`. */
  private fail(id: string, error: unknown): PluginRecord {
    const message = errorMessage(error);
    return this.engine.store.transaction(() => {
      const record = this.engine.store.plugins.update(id, { state: "error", error: message });
      this.engine.emit({
        projectId: record.projectId,
        taskId: null,
        type: "plugin.error",
        actor: "system",
        data: { pluginId: id, message },
      });
      return record;
    });
  }

  // -------------------------------------------------------------------------------------------
  // Discovery
  // -------------------------------------------------------------------------------------------

  /**
   * Every plugin directory of the home, of the directory holding the built-in plugin (plugins
   * shipped with fctry, such as `github`) and of each project, as found on disk now.
   */
  async locations(projectId?: string): Promise<PluginLocation[]> {
    const found: PluginLocation[] = [];
    if (projectId === undefined) {
      const root = join(this.engine.home, "plugins");
      for (const name of await dirNames(root)) {
        found.push({ dir: join(root, name), scope: "global", projectId: null });
      }
      const shipped = dirname(this.engine.corePluginDir);
      for (const name of await dirNames(shipped)) {
        if (name === basename(this.engine.corePluginDir)) continue;
        found.push({ dir: join(shipped, name), scope: "global", projectId: null });
      }
    }
    const projects =
      projectId === undefined
        ? this.engine.store.projects.list()
        : [this.engine.store.projects.get(projectId)].filter((project) => project !== null);
    for (const project of projects) {
      const root = join(project.repoPath, ".fctry", "plugins");
      for (const name of await dirNames(root)) {
        found.push({ dir: join(root, name), scope: "project", projectId: project.id });
      }
    }
    const withManifest: PluginLocation[] = [];
    for (const location of found) {
      if (await isFile(join(location.dir, PLUGIN_MANIFEST_FILE))) withManifest.push(location);
    }
    return withManifest;
  }

  /**
   * Adds a row for every plugin directory that has none; existing rows stay as they are, and a
   * directory removed with `plugin.remove` stays out until `plugin.add` registers it again.
   */
  async discover(projectId?: string): Promise<void> {
    for (const location of await this.locations(projectId)) {
      const id = basename(location.dir);
      if (this.engine.store.plugins.get(id) !== null) continue;
      if (this.engine.store.meta.get(pluginRemovedKey(id)) === location.dir) continue;
      await this.register(id, location);
    }
  }

  /** Inserts the row of a new plugin, disabled (or `needs_approval`, or `error` when its manifest is broken). */
  async register(id: string, location: PluginLocation): Promise<PluginRecord> {
    let manifest: PluginManifest | null = null;
    let problem: string | null = null;
    try {
      manifest = await readManifest(location.dir);
      if (manifest.id !== id) {
        problem = `${PLUGIN_MANIFEST_FILE} has id ${manifest.id}, but the plugin is ${id}`;
      }
    } catch (error) {
      problem = errorMessage(error);
    }
    const record = this.engine.store.plugins.upsert({
      id,
      scope: location.scope,
      projectId: location.projectId,
      path: location.dir,
      version: manifest?.version ?? "unknown",
      enabled: false,
      approved: false,
      state:
        problem !== null || manifest === null
          ? "error"
          : needsApproval(manifest)
            ? "needs_approval"
            : "disabled",
      error: problem,
      loadedAt: null,
    });
    return record;
  }

  // -------------------------------------------------------------------------------------------
  // Approval
  // -------------------------------------------------------------------------------------------

  /** Stores the sha256 of the approval files and marks the plugin approved. */
  async approve(id: string): Promise<void> {
    const record = this.record(id);
    const hashes = await approvalHashes(record.path);
    this.engine.store.transaction(() => {
      this.engine.store.meta.set(pluginApprovedShaKey(id), hashes);
      this.engine.store.plugins.update(id, { approved: true });
    });
  }

  /**
   * Resets `approved` when the sha256 of `fctry-plugin.json`, `server.mjs` or `ui.mjs` changed
   * since approval, and drops a plugin that may no longer run. True when it reset.
   */
  async checkApproval(id: string): Promise<boolean> {
    const record = this.record(id);
    if (!record.approved || record.id === CORE_PLUGIN_ID) return false;
    const stored = this.engine.store.meta.get(pluginApprovedShaKey(id));
    if (stored === (await approvalHashes(record.path))) return false;
    this.engine.store.plugins.update(id, { approved: false });
    await this.load(id);
    return true;
  }

  // -------------------------------------------------------------------------------------------
  // Loading
  // -------------------------------------------------------------------------------------------

  /** Ends a plugin's API object and runs its `onUnload` functions; one that throws is recorded. */
  private dispose(loaded: Loaded): void {
    loaded.active.value = false;
    for (const fn of loaded.disposers.splice(0)) {
      try {
        fn();
      } catch (error) {
        recordError(this.engine, pluginActor(loaded.pluginId), error);
      }
    }
  }

  /** Drops every registration of a plugin. */
  unload(id: string): void {
    const loaded = this.loaded.get(id);
    if (loaded !== undefined) this.dispose(loaded);
    this.loaded.delete(id);
    this.engine.processes.removePlugin(id);
    this.engine.guards.removePlugin(id);
    this.engine.gateChecks.removePlugin(id);
    this.engine.commands.removePlugin(id);
    this.engine.briefNotes.removePlugin(id);
  }

  /**
   * Drops a plugin's registrations and, when it is enabled (and approved where it must be),
   * registers its processes, gate checks, server module, patches and hooks again. A failure puts
   * it in state `error` and leaves nothing of it registered.
   */
  async load(id: string): Promise<PluginRecord> {
    if (id === CORE_PLUGIN_ID) return this.record(id);
    this.unload(id);
    const record = this.record(id);
    let manifest: PluginManifest;
    try {
      manifest = await readManifest(record.path);
      if (manifest.id !== id) {
        throw new Error(`${PLUGIN_MANIFEST_FILE} has id ${manifest.id}, but the plugin is ${id}`);
      }
    } catch (error) {
      return this.fail(id, error);
    }
    const state = this.restingState(record, manifest);
    if (state !== "enabled") {
      return this.engine.store.plugins.update(id, {
        state,
        error: null,
        version: manifest.version,
      });
    }
    const projectScope = record.projectId ?? undefined;
    const active = { value: true };
    const loaded: Loaded = {
      pluginId: id,
      projectId: record.projectId,
      dir: record.path,
      hooks: manifest.hooks ?? [],
      listeners: [],
      active,
      disposers: [],
    };
    try {
      for (const process of await readPluginProcesses(record.path, manifest)) {
        this.engine.processes.add(id, process, projectScope);
      }
      for (const check of manifest.gateChecks ?? []) {
        this.engine.gateChecks.register({
          id: qualifiedId(id, check.id),
          pluginId: id,
          projectId: record.projectId,
          kind: "command",
          config: check,
        });
      }
      if (manifest.server !== undefined) {
        await this.loadServer(record, manifest, loaded);
      }
      if (manifest.patches !== undefined && manifest.patches.length > 0) {
        this.engine.processes.setPatches(id, manifest.patches, projectScope);
        this.engine.store.plugins.update(id, { state: "enabled", error: null });
        for (const ref of new Set(manifest.patches.map((patch) => patch.process))) {
          try {
            // Resolving applies every patch; a refused one marks its plugin `error`.
            this.engine.processes.effective(record.projectId ?? "", ref);
          } catch (error) {
            if (error instanceof FctryError && error.code === "not_found") {
              throw new Error(`A patch names the unknown process ${ref}`, { cause: error });
            }
            throw error;
          }
        }
        const after = this.record(id);
        if (after.state === "error") throw new Error(after.error ?? "A patch was refused");
      }
    } catch (error) {
      this.dispose(loaded);
      this.unload(id);
      return this.fail(id, error);
    }
    this.loaded.set(id, loaded);
    return this.engine.store.transaction(() => {
      const updated = this.engine.store.plugins.update(id, {
        state: "enabled",
        error: null,
        version: manifest.version,
        loadedAt: new Date().toISOString(),
      });
      this.engine.emit({
        projectId: updated.projectId,
        taskId: null,
        type: "plugin.loaded",
        actor: "system",
        data: { pluginId: id, version: manifest.version },
      });
      return updated;
    });
  }

  /** Imports `server.mjs` (fresh after every edit) and runs its default export with the API. */
  private async loadServer(
    record: PluginRecord,
    manifest: PluginManifest,
    loaded: Loaded,
  ): Promise<void> {
    const file = join(record.path, manifest.server ?? "server.mjs");
    const { mtimeMs } = await stat(file);
    // A plugin file chosen at runtime; the `?v=` query makes an edited file import fresh.
    const module = await nativeImport(`${pathToFileURL(file).href}?v=${String(mtimeMs)}`);
    if (typeof module.default !== "function") {
      throw new Error(`${manifest.server ?? "server.mjs"} has no default export function`);
    }
    const register = module.default as PluginServerModule;
    const { promise: timeout, resolve } = Promise.withResolvers<"timeout">();
    const timer = setTimeout(() => {
      resolve("timeout");
    }, this.serverLoadTimeoutMs);
    try {
      const outcome = await Promise.race([
        Promise.resolve(register(this.api(record, manifest, loaded))),
        timeout,
      ]);
      if (outcome === "timeout") {
        throw new Error(
          `${manifest.server ?? "server.mjs"} did not finish loading within ${String(this.serverLoadTimeoutMs / 1000)} s`,
        );
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private api(record: PluginRecord, manifest: PluginManifest, loaded: Loaded): PluginServerApi {
    const { engine } = this;
    const id = record.id;
    const live = () => {
      if (!loaded.active.value) throw new Error(`Plugin ${id} was unloaded`);
    };
    const localId = (kind: string, value: string) => {
      if (!SLUG_PATTERN.test(value)) {
        throw new Error(`${kind} id ${value} must be a kebab-case id (a-z, 0-9, -)`);
      }
      return qualifiedId(id, value);
    };
    return {
      z: zodV4,
      plugin: { id, version: manifest.version, dir: record.path },
      log(message, detail) {
        if (detail === undefined) console.log(`fctry plugin ${id}: ${message}`);
        else console.log(`fctry plugin ${id}: ${message}`, detail);
      },
      guards: {
        register(guardId, fn) {
          live();
          engine.guards.register(localId("Guard", guardId), fn, id);
        },
      },
      gate: {
        register(check) {
          live();
          engine.gateChecks.register({
            id: localId("Gate check", check.id),
            pluginId: id,
            projectId: record.projectId,
            kind: "function",
            run: (ctx) => check.run(ctx),
          });
        },
      },
      commands: {
        register(def) {
          live();
          engine.commands.register({
            pluginId: id,
            definition: {
              name: def.name,
              description: def.description,
              input: def.input,
              output: z.unknown(),
              mcp: def.mcp ?? false,
              ...(def.human === true ? { human: true as const } : {}),
            },
            handler: (input, ctx) => def.handler(input, { actor: ctx.actor }),
          });
        },
        unregister(name) {
          live();
          engine.commands.remove(id, name);
        },
      },
      on(type, fn) {
        live();
        loaded.listeners.push({ type, fn });
      },
      onUnload(fn) {
        live();
        loaded.disposers.push(fn);
      },
      kv: {
        get: (key) => engine.store.pluginKv.get(id, key),
        set: (key, value) => {
          engine.store.pluginKv.set(id, key, value);
        },
        delete: (key) => {
          engine.store.pluginKv.delete(id, key);
        },
        list: (prefix) => engine.store.pluginKv.list(id, prefix),
      },
      call: (command, input) => engine.invoke(command, input, pluginActor(id)),
      home: engine.home,
      error: (code, message) => new FctryError(code, message),
      brief: {
        register(fn) {
          live();
          engine.briefNotes.register({ pluginId: id, projectId: record.projectId, fn });
        },
      },
    };
  }

  /** Every non-core plugin, in the order they were enabled (patches apply in this order). */
  inEnableOrder(): PluginRecord[] {
    const seq = (record: PluginRecord) => {
      const value = this.engine.store.meta.get(pluginEnabledSeqKey(record.id));
      return value === null ? Number.MAX_SAFE_INTEGER : Number(value);
    };
    return this.engine.store.plugins
      .list()
      .filter((record) => record.id !== CORE_PLUGIN_ID)
      .sort((a, b) => seq(a) - seq(b) || (a.id < b.id ? -1 : 1));
  }

  /** The process refs a plugin's manifest adds. */
  async processRefs(record: PluginRecord, manifest: PluginManifest): Promise<string[]> {
    try {
      return (await readPluginProcesses(record.path, manifest)).map((process) =>
        formatRef(record.id, process.id),
      );
    } catch {
      return [];
    }
  }

  // -------------------------------------------------------------------------------------------
  // Events: plugin listeners and hooks
  // -------------------------------------------------------------------------------------------

  /** Runs the plugins' `on` listeners (awaited) and starts their hooks (not awaited). */
  async deliver(event: FactoryEvent): Promise<void> {
    for (const loaded of [...this.loaded.values()]) {
      if (loaded.projectId !== null && event.projectId !== null) {
        if (loaded.projectId !== event.projectId) continue;
      }
      // No plugin hears about errors plugins caused, so failing handlers cannot trigger each other.
      if (event.type === "error.reported" && event.data.source.startsWith("plugin:")) continue;
      for (const listener of loaded.listeners) {
        if (listener.type !== "*" && listener.type !== event.type) continue;
        try {
          await listener.fn(event);
        } catch (error) {
          recordError(this.engine, pluginActor(loaded.pluginId), error, event);
        }
      }
      for (const hook of loaded.hooks) {
        if (hook.on !== "*" && hook.on !== event.type) continue;
        const run = this.runHook(loaded, hook, event).catch((error: unknown) => {
          recordError(this.engine, pluginActor(loaded.pluginId), error, event);
        });
        this.hookRuns.add(run);
        void run.finally(() => this.hookRuns.delete(run));
      }
    }
  }

  /** Resolves once every hook started so far has finished. */
  async hooksSettled(): Promise<void> {
    while (this.hookRuns.size > 0) await Promise.all([...this.hookRuns]);
  }

  /**
   * Runs a hook in the plugin directory with the event JSON on stdin and `FCTRY_URL` set;
   * rejects on a non-zero exit, a spawn error or the 30 s timeout.
   */
  private async runHook(loaded: Loaded, hook: PluginHook, event: FactoryEvent): Promise<void> {
    const config = await readHomeConfig(this.engine.home);
    const { promise, resolve, reject } = Promise.withResolvers<undefined>();
    const child = spawn(hook.run, {
      shell: true,
      cwd: loaded.dir,
      env: { ...process.env, FCTRY_URL: `http://127.0.0.1:${String(config.port)}` },
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
    });
    this.hookChildren.add(child);
    let output = "";
    const collect = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-16_384);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.stdin.on("error", () => {
      // A hook that does not read stdin closes it early; that is not a failure.
    });
    child.stdin.end(`${JSON.stringify(event)}\n`);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child);
    }, PLUGIN_HOOK_TIMEOUT_MS);
    child.on("error", (error) => {
      clearTimeout(timer);
      this.hookChildren.delete(child);
      reject(
        new Error(`Hook "${hook.run}" of ${loaded.pluginId} could not start: ${error.message}`),
      );
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      this.hookChildren.delete(child);
      if (timedOut) {
        reject(
          new Error(
            `Hook "${hook.run}" of ${loaded.pluginId} did not finish within ${String(PLUGIN_HOOK_TIMEOUT_MS / 1000)} s`,
          ),
        );
      } else if (code === 0) resolve(undefined);
      else {
        const tail = lastLines(output, 20).join("\n");
        reject(
          new Error(
            `Hook "${hook.run}" of ${loaded.pluginId} exited ${String(code)}${tail === "" ? "" : `: ${tail}`}`,
          ),
        );
      }
    });
    await promise;
  }

  /** Stops running hooks and drops every registration. */
  stop(): void {
    for (const child of this.hookChildren) killGroup(child);
    for (const id of [...this.loaded.keys()]) this.unload(id);
  }
}

/** Kills a detached child and everything its shell started. */
export function killGroup(child: ChildProcess): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}
