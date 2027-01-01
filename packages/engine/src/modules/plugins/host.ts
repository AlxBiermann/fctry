import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { readFile } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Script, constants as vmConstants } from "node:vm";
import {
  CORE_PLUGIN_ID,
  EVENT_DEPTH_ENV,
  FctryError,
  EVENT_TYPES,
  PLUGIN_EVENT_DATA_CAP_BYTES,
  PLUGIN_EVENT_LOCAL_PATTERN,
  PLUGIN_EVENT_MAX_DEPTH,
  PLUGIN_HOOK_TIMEOUT_MS,
  PLUGIN_JOB_FIRST_DELAY_MS,
  PLUGIN_JOB_TIMEOUT_MS,
  PLUGIN_LISTENER_TIMEOUT_MS,
  PLUGIN_MANIFEST_FILE,
  PLUGIN_SIGNAL_THROTTLE_MS,
  PLUGIN_SIGNAL_TIMEOUT_MS,
  SLUG_PATTERN,
  SIGNAL_NAMES,
  compareVersions,
  eventMatches,
  isPluginEventName,
  signalNameSchema,
  formatRef,
  needsApproval,
  pluginActor,
  pluginApprovedShaKey,
  pluginApprovedVersionKey,
  pluginEnabledSeqKey,
  pluginManifestSchema,
  pluginRuntimeId,
  runtimePluginId,
  qualifiedId,
  zodIssueLines,
} from "@fctry/core";
import type {
  AgentRegistration,
  AgentRuntimeId,
  AgentRuntimeInfo,
  EventSubscription,
  FactoryEvent,
  PluginHook,
  PluginButtonState,
  PluginJob,
  PluginJobFn,
  PluginManifest,
  PluginRecord,
  PluginScope,
  PluginServerApi,
  PluginServerModule,
  PluginSettingsView,
  PluginSignal,
  PluginState,
  PluginSummary,
  SignalName,
} from "@fctry/core";
import { z } from "zod";
import * as zodV4 from "zod/v4";
import { recordError } from "../../engine.ts";
import { handlingDepth } from "../../event-depth.ts";
import { readManifest, readPluginProcesses } from "../../process-loader.ts";
import type { Engine } from "../../types.ts";
import {
  approvedFiles,
  dirNames,
  isFile,
  lastLines,
  readHomeConfig,
  snapshotPlugin,
} from "./files.ts";
import type { PluginSnapshot } from "./files.ts";
import { PluginStateFiles } from "./state.ts";

function runtimeInfo(manifest: PluginManifest, enabled: boolean): AgentRuntimeInfo {
  return {
    id: pluginRuntimeId(manifest.id),
    pluginId: manifest.id,
    name: manifest.name,
    description: manifest.description ?? null,
    enabled,
    fields: enabled ? (manifest.agentRuntime?.fields ?? []) : [],
  };
}

function errorMessage(error: unknown): string {
  if (error instanceof FctryError && error.reasons !== undefined && error.reasons.length > 0) {
    return `${error.message}: ${error.reasons.join("; ")}`;
  }
  return error instanceof Error ? error.message : String(error);
}

interface Listener {
  type: EventSubscription;
  fn: (event: FactoryEvent) => void | Promise<void>;
}

interface SignalListener {
  name: SignalName;
  fn: (signal: PluginSignal) => void | Promise<void>;
}

const CORE_EVENT_TYPES: ReadonlySet<string> = new Set(EVENT_TYPES);

/** A job a plugin registered with `jobs.register`. */
interface Job {
  id: string;
  everyMinutes: number;
  fn: PluginJobFn;
  timer: NodeJS.Timeout | undefined;
  /** Milliseconds since the epoch of the next automatic run; null when none is armed. */
  nextRunAt: number | null;
  /** The run in flight. */
  running: Promise<void> | null;
  controller: AbortController | null;
}

/** What a loaded plugin holds besides its registry entries. */
interface Loaded {
  pluginId: string;
  projectId: string | null;
  dir: string;
  /** The manifest as approved: actions and launchers are read from here, not from the disk. */
  manifest: PluginManifest;
  /** The approval the plugin loaded with (`{"files": {...}}`). */
  approval: string;
  loadedAt: number;
  hooks: PluginHook[];
  listeners: Listener[];
  signalListeners: SignalListener[];
  /** The plugin's listeners run one event after the other on this chain. */
  events: Promise<void>;
  jobs: Map<string, Job>;
  settingsListeners: ((change: { projectId: string | null; keys: string[] }) => void)[];
  /** Only synchronous cleanup can still use storage while the API is being revoked. */
  phase: "active" | "disposing" | "unloaded";
  /** The plugin's `onUnload` functions. */
  disposers: (() => void | Promise<void>)[];
  /** Private to this load, published with the whole server module or discarded with it. */
  provider?: AgentRegistration;
}

/** The sentence for a plugin approved before fctry hashed every file of it. */
export const LEGACY_APPROVAL_REASON =
  "fctry now approves every file of a plugin, not only fctry-plugin.json, server.mjs and ui.mjs. Review the files and approve it again.";

/** Why a stored approval no longer matches the files; null when it matches. */
export function approvalReason(stored: string | null, snapshot: PluginSnapshot): string | null {
  if (stored === null) return null;
  if (stored === snapshot.approval) return null;
  const approved = approvedFiles(stored);
  if (approved === null) return LEGACY_APPROVAL_REASON;
  const now = approvedFiles(snapshot.approval) ?? {};
  const changes: string[] = [];
  for (const [path, sha] of Object.entries(now)) {
    if (approved[path] === undefined) changes.push(`${path} (new)`);
    else if (approved[path] !== sha) changes.push(path);
  }
  for (const path of Object.keys(approved)) {
    if (now[path] === undefined) changes.push(`${path} (removed)`);
  }
  return `Changed since approval: ${changes.sort().join(", ")}.`;
}

/** The version query that makes a plugin's modules import fresh after a change. */
const VERSION_PARAM = "fctry-plugin";
/** Plugin directories by the version their modules were imported with. */
const importedDirs = new Map<string, string>();
let importHooks = false;

/**
 * Makes a relative import inside a plugin's `server.mjs` carry the version query of its
 * importer, so a changed helper file is imported fresh with the next load instead of coming
 * from Node's module cache. Files outside the plugin and in `node_modules` resolve as usual.
 */
function ensureImportHooks(): void {
  if (importHooks) return;
  importHooks = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context);
      const parent = context.parentURL;
      if (parent?.startsWith("file:") !== true || !resolved.url.startsWith("file:")) {
        return resolved;
      }
      const version = new URL(parent).searchParams.get(VERSION_PARAM);
      const dir = version === null ? undefined : importedDirs.get(version);
      if (version === null || dir === undefined) return resolved;
      const target = new URL(resolved.url);
      const path = fileURLToPath(target);
      if (!path.startsWith(`${dir}${sep}`) || path.includes(`${sep}node_modules${sep}`)) {
        return resolved;
      }
      target.searchParams.set(VERSION_PARAM, version);
      return { ...resolved, url: target.href };
    },
  });
}

/** The error a run gets when it is stopped. */
class Stopped extends Error {}

/** `promise`, or `onTimeout()`'s value once `ms` passed first. */
async function within<T>(promise: Promise<T>, ms: number, onTimeout: () => T): Promise<T> {
  const { promise: timeout, resolve } = Promise.withResolvers<T>();
  const timer = setTimeout(() => {
    resolve(onTimeout());
  }, ms);
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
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
  /** File changes can revoke a running provider even when normal disable/reload is blocked. */
  onProviderUnload: ((runtime: AgentRuntimeId) => Promise<void>) | undefined;
  /** Listener and hook runs not yet finished. */
  private readonly runs = new Set<Promise<void>>();
  private readonly hookChildren = new Set<ChildProcess>();
  private readonly stateFiles = new Map<string, PluginStateFiles>();
  private queue: Promise<unknown> = Promise.resolve();
  /** `SERVER_LOAD_TIMEOUT_MS`; tests shorten it. */
  serverLoadTimeoutMs = SERVER_LOAD_TIMEOUT_MS;
  /** `PLUGIN_LISTENER_TIMEOUT_MS`; tests shorten it. */
  listenerTimeoutMs = PLUGIN_LISTENER_TIMEOUT_MS;
  /** `PLUGIN_JOB_TIMEOUT_MS`; tests shorten it. */
  jobTimeoutMs = PLUGIN_JOB_TIMEOUT_MS;
  /** `PLUGIN_JOB_FIRST_DELAY_MS`; tests shorten it. */
  jobFirstDelayMs = PLUGIN_JOB_FIRST_DELAY_MS;
  /** `PLUGIN_SIGNAL_TIMEOUT_MS`; tests shorten it. */
  signalTimeoutMs = PLUGIN_SIGNAL_TIMEOUT_MS;
  /** `PLUGIN_SIGNAL_THROTTLE_MS`; tests shorten it. */
  signalThrottleMs = PLUGIN_SIGNAL_THROTTLE_MS;
  /** When a signal last reached a plugin, by plugin, signal and target. */
  private readonly signalsSent = new Map<string, number>();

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
    const needs = manifest !== null && record.id !== CORE_PLUGIN_ID && needsApproval(manifest);
    return {
      ...record,
      name: manifest?.name ?? record.id,
      description: manifest?.description ?? null,
      needsApproval: needs,
      approvalReason:
        needs && !record.approved
          ? approvalReason(
              this.engine.store.meta.get(pluginApprovedShaKey(record.id)),
              await snapshotPlugin(record.path),
            )
          : null,
    };
  }

  /** The settings and secrets files of a plugin (kept for the daemon's lifetime). */
  stateOf(id: string): PluginStateFiles {
    let files = this.stateFiles.get(id);
    if (files === undefined) {
      files = new PluginStateFiles(this.engine.home, id);
      this.stateFiles.set(id, files);
    }
    return files;
  }

  /** The manifest a loaded plugin was approved with; null when it is not loaded. */
  loadedManifest(id: string): PluginManifest | null {
    return this.loaded.get(id)?.manifest ?? null;
  }

  /** Bind a resumed session to the approved code, even when its version did not change. */
  loadedApproval(id: string): string | undefined {
    return this.loaded.get(id)?.approval;
  }

  /** Only the approved, successfully loaded instance in the requested project's scope. */
  agentProvider(runtime: AgentRuntimeId, projectId: string): AgentRegistration | null {
    const id = runtimePluginId(runtime);
    const loaded = id && this.loaded.get(id);
    if (!loaded || loaded.phase !== "active" || !loaded.provider) return null;
    if (loaded.projectId !== null && loaded.projectId !== projectId) return null;
    return loaded.provider;
  }

  hasAgentRuns(id: string): boolean {
    const runtime = pluginRuntimeId(id);
    return this.engine.store.agentRuns.open().some((run) => run.runtime === runtime);
  }

  /** An ordinary lifecycle operation must never orphan a conversation or an in-flight start. */
  requireIdleProvider(id: string): void {
    if (this.loaded.get(id)?.provider && this.hasAgentRuns(id))
      throw new FctryError(
        "conflict",
        `Stop the open agent runs for ${id} in Agents before changing this plugin.`,
      );
  }

  /** Used synchronously for dispatch. No filesystem reads and no disabled configuration. */
  activeRuntimes(projectId: string): AgentRuntimeInfo[] {
    const entries: AgentRuntimeInfo[] = [];
    for (const { manifest, provider, projectId: scope, phase } of this.loaded.values()) {
      if (!provider || phase !== "active" || (scope !== null && scope !== projectId)) continue;
      entries.push(runtimeInfo(manifest, true));
    }
    return entries;
  }

  /** Settings advertises inactive providers too, without importing their servers. */
  async agentCatalog(projectId: string): Promise<AgentRuntimeInfo[]> {
    const active = this.activeRuntimes(projectId);
    const result = await Promise.all(
      this.engine.store.plugins.list().map(async (record) => {
        if (
          record.id === CORE_PLUGIN_ID ||
          (record.projectId !== null && record.projectId !== projectId)
        )
          return null;
        const current = active.find((entry) => entry.pluginId === record.id);
        if (current) return current;
        const manifest = await this.manifestOf(record);
        if (!manifest?.agentRuntime || manifest.id !== record.id) return null;
        return runtimeInfo(manifest, false);
      }),
    );
    return result.filter((entry) => entry !== null);
  }

  /** The projects a plugin serves: its own project, or every project for a global plugin. */
  private projectsOf(record: PluginRecord): string[] {
    if (record.projectId !== null) return [record.projectId];
    return this.engine.store.projects.list().map((project) => project.id);
  }

  /** `plugin.settings`: the declared settings' values; a secret only says whether it is set. */
  async settingsView(record: PluginRecord): Promise<PluginSettingsView> {
    const manifest = await this.manifestOf(record);
    return this.stateOf(record.id).view(manifest?.settings ?? [], this.projectsOf(record));
  }

  /** `plugin.configure`: checks and stores the values and tells a loaded plugin. */
  async configure(
    record: PluginRecord,
    projectId: string | null,
    values: Readonly<Record<string, unknown>>,
  ): Promise<PluginSettingsView> {
    const manifest = await readManifest(record.path);
    if (projectId !== null && !this.projectsOf(record).includes(projectId)) {
      throw new FctryError("not_found", `Plugin ${record.id} does not serve project ${projectId}`);
    }
    const keys = this.stateOf(record.id).configure(manifest.settings ?? [], values, projectId);
    const loaded = this.loaded.get(record.id);
    if (loaded !== undefined) this.settingsChanged(loaded, { projectId, keys });
    return this.settingsView(record);
  }

  private settingsChanged(loaded: Loaded, change: { projectId: string | null; keys: string[] }) {
    for (const fn of loaded.settingsListeners) {
      try {
        fn(change);
      } catch (error) {
        recordError(this.engine, pluginActor(loaded.pluginId), error);
      }
    }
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
   * directory removed with `plugin.remove` stays out until `plugin.add` registers it again. A
   * shipped plugin of another fctry installation (fnm or nvm install one per Node version) moves to
   * this installation's directory, like the built-in plugin does.
   */
  async discover(projectId?: string): Promise<void> {
    for (const location of await this.locations(projectId)) {
      const id = basename(location.dir);
      const existing = this.engine.store.plugins.get(id);
      if (existing !== null) {
        if (existing.scope === "global" && this.otherInstallation(existing.path, location.dir)) {
          this.engine.store.plugins.update(id, { path: location.dir });
        }
        continue;
      }
      const removed = this.engine.store.meta.get(pluginRemovedKey(id));
      if (removed === location.dir) continue;
      if (removed !== null && this.otherInstallation(removed, location.dir)) continue;
      await this.register(id, location);
    }
  }

  /**
   * Whether `path` is the shipped plugin at `dir` in another fctry installation: `dir` lies beside
   * the built-in plugin and both end in the same `<package>/plugins/<id>`. A plugin of the home
   * (`.fctry/plugins/<id>`) or one added from elsewhere does not match.
   */
  private otherInstallation(path: string, dir: string): boolean {
    if (path === dir || dirname(dir) !== dirname(this.engine.corePluginDir)) return false;
    return path.split(sep).slice(-3).join(sep) === dir.split(sep).slice(-3).join(sep);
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

  /**
   * Stores the sha256 of every covered file of the plugin and the installed fctry version, and
   * marks it approved.
   */
  async approve(id: string): Promise<void> {
    const record = this.record(id);
    const { approval } = await snapshotPlugin(record.path);
    const installed = await this.installedVersion();
    this.requireIdleProvider(id);
    this.engine.store.transaction(() => {
      this.pinApproval(id, approval, installed);
      this.engine.store.plugins.update(id, { approved: true });
    });
  }

  private pinApproval(id: string, approval: string, installed: string | null): void {
    this.engine.store.meta.set(pluginApprovedShaKey(id), approval);
    if (installed === null) this.engine.store.meta.delete(pluginApprovedVersionKey(id));
    else this.engine.store.meta.set(pluginApprovedVersionKey(id), installed);
  }

  /**
   * The version in the `package.json` of the fctry package holding the built-in plugin, read from
   * disk now: an update replaces it together with the shipped plugins, also while the daemon runs.
   * Null without one (a source checkout).
   */
  private async installedVersion(): Promise<string | null> {
    const file = join(dirname(dirname(this.engine.corePluginDir)), "package.json");
    try {
      const parsed = z
        .object({ version: z.string() })
        .safeParse(JSON.parse(await readFile(file, "utf8")));
      return parsed.success ? parsed.data.version : null;
    } catch {
      return null;
    }
  }

  /**
   * After the covered files of an approved plugin changed. A shipped plugin (a directory beside
   * the built-in plugin; its files come with fctry's own code, which runs without an approval)
   * whose installed fctry version differs from the one it was approved under came with an update
   * of fctry, so its approval moves to the new files (`approval`). Any other change, a shipped
   * plugin's under the same version included, withdraws the approval.
   */
  private async filesChanged(record: PluginRecord, approval: string): Promise<PluginRecord> {
    const shipped =
      record.scope === "global" && dirname(record.path) === dirname(this.engine.corePluginDir);
    const approvedUnder = this.engine.store.meta.get(pluginApprovedVersionKey(record.id));
    const installed = shipped ? await this.installedVersion() : null;
    if (installed === null || approvedUnder === null || installed === approvedUnder) {
      return this.engine.store.plugins.update(record.id, { approved: false });
    }
    this.pinApproval(record.id, approval, installed);
    return record;
  }

  /**
   * Loads the plugin again when any covered file was added, changed or removed since approval: a
   * shipped plugin updated with fctry keeps its approval, any other loses it and is dropped (see
   * `filesChanged`). True when it reloaded.
   */
  async checkApproval(id: string): Promise<boolean> {
    const record = this.record(id);
    if (!record.approved || record.id === CORE_PLUGIN_ID) return false;
    const { approval } = await snapshotPlugin(record.path);
    if (this.engine.store.meta.get(pluginApprovedShaKey(id)) === approval) return false;
    await this.filesChanged(record, approval);
    await this.load(id);
    return true;
  }

  // -------------------------------------------------------------------------------------------
  // Loading
  // -------------------------------------------------------------------------------------------

  /**
   * Ends a plugin's API object, stops its jobs and runs its `onUnload` functions; one that throws
   * is recorded.
   */
  private dispose(loaded: Loaded): void {
    loaded.phase = "disposing";
    for (const job of loaded.jobs.values()) this.stopJob(job);
    loaded.jobs.clear();
    for (const fn of loaded.disposers.splice(0)) {
      try {
        // A JS disposer can return a promise. Observe errors without extending its access.
        const result = fn();
        if (result !== undefined) {
          void Promise.resolve(result).catch((error: unknown) => {
            recordError(this.engine, pluginActor(loaded.pluginId), error);
          });
        }
      } catch (error) {
        recordError(this.engine, pluginActor(loaded.pluginId), error);
      }
    }
    loaded.phase = "unloaded";
  }

  /** Drops every registration of a plugin. */
  unload(id: string): void {
    const loaded = this.loaded.get(id);
    if (loaded?.provider && this.onProviderUnload && this.hasAgentRuns(id)) {
      // Invalidate dispatch and callbacks now, before releasing the plugin's resources.
      loaded.phase = "disposing";
      this.track(
        this.onProviderUnload(pluginRuntimeId(id)).catch((error: unknown) => {
          recordError(this.engine, pluginActor(id), error);
        }),
      );
    }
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
   * it in state `error` and leaves nothing of it registered. Loading belongs to no chain of
   * plugin events, also when one led to it: timers the module starts would keep its depth.
   */
  load(id: string): Promise<PluginRecord> {
    return handlingDepth.exit(() => this.loadNow(id));
  }

  private async loadNow(id: string): Promise<PluginRecord> {
    if (id === CORE_PLUGIN_ID) return this.record(id);
    this.unload(id);
    let record = this.record(id);
    let manifest: PluginManifest;
    let snapshot: PluginSnapshot;
    try {
      // The manifest is parsed from the very bytes the approval is checked against.
      snapshot = await snapshotPlugin(record.path);
      manifest = parseManifest(record.path, snapshot);
      if (manifest.id !== id) {
        throw new Error(`${PLUGIN_MANIFEST_FILE} has id ${manifest.id}, but the plugin is ${id}`);
      }
      if (
        manifest.agentRuntime &&
        (id === "herdr" || id === "t3") &&
        (record.scope !== "global" || record.path !== join(dirname(this.engine.corePluginDir), id))
      ) {
        throw new Error(`The ${id} agent runtime is reserved for the plugin shipped with fctry.`);
      }
    } catch (error) {
      return this.fail(id, error);
    }
    if (record.approved && needsApproval(manifest)) {
      if (this.engine.store.meta.get(pluginApprovedShaKey(id)) !== snapshot.approval) {
        record = await this.filesChanged(record, snapshot.approval);
      } else if (this.engine.store.meta.get(pluginApprovedVersionKey(id)) === null) {
        // An approval from before fctry recorded the version: the files are the approved ones.
        const installed = await this.installedVersion();
        if (installed !== null) {
          this.engine.store.meta.set(pluginApprovedVersionKey(id), installed);
        }
      }
    }
    const state = this.restingState(record, manifest);
    if (state !== "enabled") {
      return this.engine.store.plugins.update(id, {
        state,
        error: null,
        version: manifest.version,
      });
    }
    if (
      manifest.minFctryVersion !== undefined &&
      compareVersions(this.engine.version, manifest.minFctryVersion) < 0
    ) {
      return this.fail(id, new Error(tooOld(manifest, this.engine.version)));
    }
    const projectScope = record.projectId ?? undefined;
    const loaded: Loaded = {
      pluginId: id,
      projectId: record.projectId,
      dir: record.path,
      manifest,
      approval: snapshot.approval,
      loadedAt: Date.now(),
      hooks: manifest.hooks ?? [],
      listeners: [],
      signalListeners: [],
      events: Promise.resolve(),
      jobs: new Map(),
      settingsListeners: [],
      phase: "active",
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
        const { port } = await readHomeConfig(this.engine.home);
        await this.loadServer(
          record,
          manifest,
          loaded,
          snapshot,
          `http://127.0.0.1:${String(port)}`,
        );
        if (manifest.agentRuntime && !loaded.provider)
          throw new Error(
            "server.mjs must register the agent runtime with fctry.agents.register().",
          );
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
    // Like an action with `via: "command"`, a button whose command is missing is only unusable;
    // unlike the action it is named as a plugin error, since a person sees it on the page.
    for (const button of manifest.buttons ?? []) {
      const problem = this.buttonProblem(button.command);
      if (problem !== null) {
        recordError(
          this.engine,
          pluginActor(id),
          new Error(`Button "${button.title}" cannot run: ${problem}`),
        );
      }
    }
    for (const job of loaded.jobs.values()) this.armJob(loaded, job);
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

  /**
   * Imports `server.mjs` and the plugin files it imports (fresh after every change to any file
   * of the plugin) and runs its default export with the API.
   */
  private async loadServer(
    record: PluginRecord,
    manifest: PluginManifest,
    loaded: Loaded,
    snapshot: PluginSnapshot,
    url: string,
  ): Promise<void> {
    const file = join(record.path, manifest.server ?? "server.mjs");
    ensureImportHooks();
    const version = `${record.id}-${createHash("sha256").update(snapshot.approval).digest("hex").slice(0, 16)}`;
    importedDirs.set(version, record.path);
    const moduleUrl = new URL(pathToFileURL(file).href);
    moduleUrl.searchParams.set(VERSION_PARAM, version);
    const module = await nativeImport(moduleUrl.href);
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
        Promise.resolve(register(this.api(record, manifest, loaded, url))),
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

  private api(
    record: PluginRecord,
    manifest: PluginManifest,
    loaded: Loaded,
    url: string,
  ): PluginServerApi {
    const { engine } = this;
    const id = record.id;
    const live = (access?: "storage") => {
      if (loaded.phase === "active") return;
      if (loaded.phase === "disposing" && access === "storage") return;
      throw new Error(`Plugin ${id} was unloaded`);
    };
    const kv = () => {
      live("storage");
      return engine.store.pluginKv;
    };
    const files = () => {
      live("storage");
      return this.stateOf(id);
    };
    const slug = (kind: string, value: string) => {
      if (!SLUG_PATTERN.test(value)) {
        throw new Error(`${kind} id ${value} must be a kebab-case id (a-z, 0-9, -)`);
      }
      return value;
    };
    const localId = (kind: string, value: string) => qualifiedId(id, slug(kind, value));
    const localJobId = (value: string) => slug("Job", value);
    return {
      z: zodV4,
      plugin: { id, version: manifest.version, dir: record.path },
      agents: {
        register(provider) {
          live();
          if (!manifest.agentRuntime)
            throw new Error("Declare agentRuntime in fctry-plugin.json first.");
          if (loaded.provider) throw new Error("This plugin already registered its agent runtime.");
          const direct = typeof (provider as { start?: unknown } | null)?.start === "function";
          const adapter =
            typeof (provider as { configure?: unknown } | null)?.configure === "function";
          if (direct === adapter)
            throw new Error("Provide either start(input, emit) or configure(context).");
          loaded.provider = provider;
        },
        hasOpen: () => {
          live();
          return this.hasAgentRuns(id);
        },
      },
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
            // `invoke` parsed `input` with `def.input` before calling the handler.
            handler: (input, ctx) =>
              def.handler(input as zodV4.output<typeof def.input>, { actor: ctx.actor }),
          });
        },
        unregister(name) {
          live();
          engine.commands.remove(id, name);
        },
      },
      on(type, fn) {
        live();
        if (type !== "*" && !CORE_EVENT_TYPES.has(type) && !isPluginEventName(type)) {
          throw new Error(
            `fctry.on: ${String(type)} is neither an event type nor a plugin event like github.synced`,
          );
        }
        loaded.listeners.push({ type, fn });
      },
      emit: (name, data = {}, where = {}) => {
        live();
        return this.emitPluginEvent(record, name, data, where);
      },
      onSignal(name, fn) {
        live();
        if (!signalNameSchema.safeParse(name).success) {
          throw new Error(`fctry.onSignal: ${name} is not a signal (${SIGNAL_NAMES.join(", ")})`);
        }
        loaded.signalListeners.push({ name, fn });
      },
      onUnload(fn) {
        live();
        loaded.disposers.push(fn);
      },
      kv: {
        get: (key) => kv().get(id, key),
        set: (key, value) => {
          kv().set(id, key, value);
        },
        delete: (key) => {
          kv().delete(id, key);
        },
        list: (prefix) => kv().list(id, prefix),
      },
      call: async (command, input) => {
        live();
        return engine.invoke(command, input, pluginActor(id));
      },
      home: engine.home,
      url,
      error: (code, message) => new FctryError(code, message),
      brief: {
        register(fn) {
          live();
          engine.briefNotes.register({ pluginId: id, projectId: record.projectId, fn });
        },
      },
      settings: {
        get: (projectId) => files().values(manifest.settings ?? [], projectId ?? null),
        set: (values, projectId) => {
          live();
          const keys = this.stateOf(id).configure(
            manifest.settings ?? [],
            values,
            projectId ?? null,
          );
          this.settingsChanged(loaded, { projectId: projectId ?? null, keys });
        },
        onChange(fn) {
          live();
          loaded.settingsListeners.push(fn);
        },
      },
      secrets: {
        get: (key) => files().secret(key),
        set: (key, value) => {
          files().setSecret(key, value);
        },
        delete: (key) => {
          files().deleteSecret(key);
        },
        keys: () => files().secretKeys(),
      },
      jobs: {
        register: (jobId, options, fn) => {
          live();
          this.registerJob(loaded, localJobId(jobId), options.everyMinutes, fn);
        },
        unregister: (jobId) => {
          live();
          const job = loaded.jobs.get(jobId);
          if (job === undefined) return;
          this.stopJob(job);
          loaded.jobs.delete(jobId);
        },
        run: (jobId) => this.runJobNow(loaded, jobId, "manual"),
      },
    };
  }

  // -------------------------------------------------------------------------------------------
  // Jobs
  // -------------------------------------------------------------------------------------------

  private registerJob(loaded: Loaded, id: string, everyMinutes: number, fn: PluginJobFn): void {
    if (!Number.isFinite(everyMinutes) || everyMinutes < 0) {
      throw new Error(`Job ${id}: everyMinutes must be 0 or more`);
    }
    const before = loaded.jobs.get(id);
    if (before !== undefined) clearTimeout(before.timer);
    const job: Job = {
      id,
      everyMinutes,
      fn,
      timer: undefined,
      nextRunAt: null,
      running: before?.running ?? null,
      controller: before?.controller ?? null,
    };
    loaded.jobs.set(id, job);
    // Jobs registered while the module loads are armed once the plugin is in; later ones now.
    if (this.loaded.get(loaded.pluginId) === loaded) this.armJob(loaded, job);
  }

  /** Arms the next automatic run of a job: its interval after the last run, not before the first delay. */
  private armJob(loaded: Loaded, job: Job): void {
    clearTimeout(job.timer);
    job.timer = undefined;
    job.nextRunAt = null;
    if (loaded.phase !== "active" || job.everyMinutes === 0 || job.running !== null) return;
    const history = this.stateOf(loaded.pluginId).job(job.id);
    const finished =
      history?.lastRunAt == null
        ? Number.NaN
        : Date.parse(history.lastRunAt) + (history.lastDurationMs ?? 0);
    const due = Number.isNaN(finished) ? 0 : finished + job.everyMinutes * 60_000;
    const at = Math.max(due, loaded.loadedAt + this.jobFirstDelayMs, Date.now());
    job.nextRunAt = at;
    // A scheduled run starts no chain of plugin events, also when the run before was part of one.
    job.timer = handlingDepth.exit(() =>
      setTimeout(() => {
        void this.runJob(loaded, job, "schedule");
      }, at - Date.now()),
    );
    job.timer.unref();
  }

  private stopJob(job: Job): void {
    clearTimeout(job.timer);
    job.timer = undefined;
    job.nextRunAt = null;
    job.controller?.abort(new Stopped("The plugin was unloaded"));
  }

  /** Runs a job unless it is running already; its outcome is its history, a failure also an error row. */
  private runJob(loaded: Loaded, job: Job, trigger: "schedule" | "manual"): Promise<void> {
    if (job.running !== null) return job.running;
    clearTimeout(job.timer);
    job.timer = undefined;
    job.nextRunAt = null;
    const files = this.stateOf(loaded.pluginId);
    const controller = new AbortController();
    job.controller = controller;
    const started = Date.now();
    const timeoutMs = this.jobTimeoutMs;
    const run = async () => {
      let failure: unknown = null;
      const { promise: aborted, reject } = Promise.withResolvers<never>();
      controller.signal.addEventListener("abort", () => {
        reject(controller.signal.reason as Error);
      });
      aborted.catch(() => undefined);
      const timer = setTimeout(() => {
        controller.abort(
          new Error(
            `Job ${job.id} of ${loaded.pluginId} did not finish within ${String(timeoutMs / 1000)} s`,
          ),
        );
      }, timeoutMs);
      try {
        await Promise.race([
          Promise.resolve().then(() => job.fn({ signal: controller.signal, trigger })),
          aborted,
        ]);
      } catch (error) {
        failure = error;
      } finally {
        clearTimeout(timer);
      }
      job.running = null;
      job.controller = null;
      if (loaded.phase !== "active" || failure instanceof Stopped) return;
      const message = failure === null ? null : errorMessage(failure);
      const previous = files.job(job.id)?.lastError ?? null;
      files.setJob(job.id, {
        lastRunAt: new Date(started).toISOString(),
        lastDurationMs: Date.now() - started,
        lastError: message,
      });
      // One error row per new failure, not one per run while it lasts.
      if (message !== null && message !== previous) {
        recordError(this.engine, pluginActor(loaded.pluginId), failure);
      }
      this.armJob(loaded, job);
    };
    job.running = run();
    return job.running;
  }

  private jobState(loaded: Loaded, job: Job): PluginJob {
    const history = this.stateOf(loaded.pluginId).job(job.id);
    return {
      id: job.id,
      everyMinutes: job.everyMinutes,
      running: job.running !== null,
      lastRunAt: history?.lastRunAt ?? null,
      lastDurationMs: history?.lastDurationMs ?? null,
      lastError: history?.lastError ?? null,
      nextRunAt: job.nextRunAt === null ? null : new Date(job.nextRunAt).toISOString(),
    };
  }

  private async runJobNow(
    loaded: Loaded,
    jobId: string,
    trigger: "schedule" | "manual",
  ): Promise<PluginJob> {
    const job = loaded.jobs.get(jobId);
    if (job === undefined || loaded.phase !== "active") {
      throw new FctryError("not_found", `Plugin ${loaded.pluginId} has no job ${jobId}`);
    }
    await this.runJob(loaded, job, trigger);
    return this.jobState(loaded, job);
  }

  /** `plugin.run`: runs a job of a loaded plugin now. */
  async runNow(pluginId: string, jobId: string): Promise<PluginJob> {
    this.record(pluginId);
    const loaded = this.loaded.get(pluginId);
    if (loaded === undefined) {
      throw new FctryError("conflict", `Plugin ${pluginId} is not loaded. Enable it first.`);
    }
    return this.runJobNow(loaded, jobId, "manual");
  }

  /** Why a loaded plugin's button cannot run `command`; null when it can. */
  private buttonProblem(command: string): string | null {
    const registered = this.engine.commands.get(command);
    if (registered === null) return `server.mjs does not register ${command}.`;
    if (registered.definition.human !== true) {
      return `${command} is registered without human: true.`;
    }
    return null;
  }

  /** The manifest's buttons with whether a person can use them now, and why not. */
  buttons(record: PluginRecord, manifest: PluginManifest | null): PluginButtonState[] {
    const loaded = this.loaded.has(record.id);
    const awaitsApproval = manifest !== null && needsApproval(manifest) && !record.approved;
    const notLoaded =
      record.state === "error"
        ? "The plugin did not load. Fix it, then reload."
        : awaitsApproval
          ? "Approve the plugin to use this."
          : "Enable the plugin to use this.";
    return (manifest?.buttons ?? []).map((button) => {
      const reason = loaded ? this.buttonProblem(button.command) : notLoaded;
      return {
        command: button.command,
        title: button.title,
        help: button.help ?? null,
        available: reason === null,
        reason,
      };
    });
  }

  /** The jobs of a loaded plugin, by id. */
  jobs(pluginId: string): PluginJob[] {
    const loaded = this.loaded.get(pluginId);
    if (loaded === undefined) return [];
    return [...loaded.jobs.values()]
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((job) => this.jobState(loaded, job));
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

  /**
   * Hands an event to the plugins' `on` listeners and hooks without waiting for them, so a slow
   * plugin never holds up the engine. Each plugin's listeners see events in order; one that runs
   * past `listenerTimeoutMs` is recorded as an error, and the next event goes on without it.
   */
  deliver(event: FactoryEvent): void {
    // A core event written while a plugin event was handled continues that chain.
    const depth = event.type === "plugin.event" ? event.data.depth : handlingDepth.getStore();
    for (const loaded of [...this.loaded.values()]) {
      if (loaded.projectId !== null && event.projectId !== null) {
        if (loaded.projectId !== event.projectId) continue;
      }
      // No plugin hears about errors plugins caused, so failing handlers cannot trigger each other.
      if (event.type === "error.reported" && event.data.source.startsWith("plugin:")) continue;
      // A plugin event goes to every plugin but the one that emitted it.
      if (event.type === "plugin.event" && event.data.pluginId === loaded.pluginId) continue;
      const listeners = loaded.listeners.filter((listener) => eventMatches(listener.type, event));
      if (listeners.length > 0) {
        loaded.events = loaded.events.then(() =>
          this.runListeners(loaded, listeners, event, depth),
        );
        this.track(loaded.events);
      }
      const hooks = loaded.hooks.filter((hook) => eventMatches(hook.on, event));
      if (hooks.length > 0) {
        this.track(
          this.runHooks(loaded, hooks, event, depth).catch((error: unknown) => {
            recordError(this.engine, pluginActor(loaded.pluginId), error, event);
          }),
        );
      }
    }
  }

  private track(run: Promise<void>): void {
    this.runs.add(run);
    void run.finally(() => this.runs.delete(run));
  }

  private async runListeners(
    loaded: Loaded,
    listeners: readonly Listener[],
    event: FactoryEvent,
    depth: number | undefined,
  ): Promise<void> {
    for (const listener of listeners) {
      if (loaded.phase !== "active") return;
      const timeoutMs = this.listenerTimeoutMs;
      const outcome = await within(
        Promise.resolve()
          // An emit inside the listener is one level deeper than `depth`; without one it starts at 0.
          .then(() =>
            depth === undefined
              ? handlingDepth.exit(() => listener.fn(event))
              : handlingDepth.run(depth, () => listener.fn(event)),
          )
          .then(
            () => null,
            (error: unknown) => error,
          ),
        timeoutMs,
        () =>
          new Error(
            `A listener of ${loaded.pluginId} for ${event.type} did not finish within ${String(timeoutMs / 1000)} s`,
          ),
      );
      if (outcome !== null) {
        recordError(this.engine, pluginActor(loaded.pluginId), outcome, event);
      }
    }
  }

  /**
   * Runs the hooks for an event while the plugin's files are still the approved ones. A shipped
   * plugin changed by an update of fctry loads again and its new hooks get the event; any other
   * changed plugin loses its approval instead (`plugin.get` names the changed files).
   */
  private async runHooks(
    loaded: Loaded,
    hooks: readonly PluginHook[],
    event: FactoryEvent,
    depth: number | undefined,
  ) {
    if ((await snapshotPlugin(loaded.dir)).approval !== loaded.approval) {
      await this.exclusive(async () => {
        if (this.engine.store.plugins.get(loaded.pluginId) === null) return; // removed meanwhile
        if (await this.checkApproval(loaded.pluginId)) await this.engine.skills.rebuild();
      });
      // Also when another call reloaded the plugin meanwhile: the event reaches its new hooks.
      const fresh = this.loaded.get(loaded.pluginId);
      if (fresh === undefined || fresh === loaded) return;
      const freshHooks = fresh.hooks.filter((hook) => eventMatches(hook.on, event));
      if (freshHooks.length > 0) await this.runHooks(fresh, freshHooks, event, depth);
      return;
    }
    await Promise.all(
      hooks.map((hook) =>
        this.runHook(loaded, hook, event, depth).catch((error: unknown) => {
          recordError(this.engine, pluginActor(loaded.pluginId), error, event);
        }),
      ),
    );
  }

  /**
   * `fctry.emit`: writes the `plugin.event` `<pluginId>.<name>` of a task or project the plugin
   * serves. Refused for a bad name, data that is not a JSON object or is too large, a task or
   * project that does not exist, and a chain of plugin events deeper than
   * `PLUGIN_EVENT_MAX_DEPTH`.
   */
  private emitPluginEvent(
    record: PluginRecord,
    name: string,
    data: Record<string, unknown>,
    where: { taskId?: string; projectId?: string },
  ): FactoryEvent<"plugin.event"> {
    const { id } = record;
    if (!PLUGIN_EVENT_LOCAL_PATTERN.test(name)) {
      throw new Error(
        `fctry.emit: ${name} must be a name like synced (a-z, 0-9, _), without the plugin id`,
      );
    }
    if (!isPluginEventName(`${id}.${name}`)) {
      throw new Error(
        `fctry.emit: ${id} is a namespace of core events (like ${id}.created); a plugin with this id cannot emit events`,
      );
    }
    // Plugins are plain JavaScript: the type does not hold them to an object.
    const given: unknown = data;
    if (typeof given !== "object" || given === null || Array.isArray(given)) {
      throw new Error(`fctry.emit: the data of ${id}.${name} must be a JSON object`);
    }
    const json = JSON.stringify(data);
    if (Buffer.byteLength(json, "utf8") > PLUGIN_EVENT_DATA_CAP_BYTES) {
      throw new Error(
        `fctry.emit: the data of ${id}.${name} is larger than ${String(PLUGIN_EVENT_DATA_CAP_BYTES)} bytes as JSON`,
      );
    }
    const parent = handlingDepth.getStore();
    const depth = parent === undefined ? 0 : parent + 1;
    if (depth > PLUGIN_EVENT_MAX_DEPTH) {
      throw new Error(
        `fctry.emit: ${id}.${name} would follow ${String(depth)} plugin events in a row; at most ${String(PLUGIN_EVENT_MAX_DEPTH)} may lead to one another`,
      );
    }
    let taskId: string | null = null;
    let projectId = where.projectId ?? null;
    if (where.taskId !== undefined) {
      const task = this.engine.store.tasks.get(where.taskId);
      if (task === null) throw new Error(`fctry.emit: task ${where.taskId} not found`);
      if (projectId !== null && projectId !== task.project_id) {
        throw new Error(`fctry.emit: task ${task.id} is not part of project ${projectId}`);
      }
      taskId = task.id;
      projectId = task.project_id;
    } else if (projectId !== null && this.engine.store.projects.get(projectId) === null) {
      throw new Error(`fctry.emit: project ${projectId} not found`);
    }
    if (record.projectId !== null) {
      projectId ??= record.projectId;
      if (projectId !== record.projectId) {
        throw new Error(`fctry.emit: ${id} serves the project ${record.projectId} only`);
      }
    }
    const payload = JSON.parse(json) as Record<string, unknown>;
    return this.engine.store.transaction(() =>
      this.engine.emit({
        projectId,
        taskId,
        type: "plugin.event",
        actor: pluginActor(id),
        data: { pluginId: id, name: `${id}.${name}`, data: payload, depth },
      }),
    ) as FactoryEvent<"plugin.event">;
  }

  /**
   * `signal.send`: hands a signal to the `onSignal` listeners of every loaded plugin that serves
   * its project, without waiting for them, at most once per `signalThrottleMs` for the same
   * plugin, signal and target. Returns how many plugins got it.
   */
  signal(signal: PluginSignal): number {
    const now = Date.now();
    if (this.signalsSent.size > 1_000) {
      for (const [key, at] of this.signalsSent) {
        if (now - at >= this.signalThrottleMs) this.signalsSent.delete(key);
      }
    }
    let delivered = 0;
    for (const loaded of this.loaded.values()) {
      if (
        loaded.projectId !== null &&
        signal.projectId !== null &&
        loaded.projectId !== signal.projectId
      ) {
        continue;
      }
      const listeners = loaded.signalListeners.filter((listener) => listener.name === signal.name);
      if (listeners.length === 0) continue;
      const key = JSON.stringify([
        loaded.pluginId,
        signal.name,
        signal.taskId,
        signal.projectId,
        signal.process,
      ]);
      const last = this.signalsSent.get(key);
      if (last !== undefined && now - last < this.signalThrottleMs) continue;
      this.signalsSent.set(key, now);
      delivered += 1;
      this.track(this.runSignal(loaded, listeners, signal));
    }
    return delivered;
  }

  private async runSignal(
    loaded: Loaded,
    listeners: readonly SignalListener[],
    signal: PluginSignal,
  ): Promise<void> {
    for (const listener of listeners) {
      if (loaded.phase !== "active") return;
      const timeoutMs = this.signalTimeoutMs;
      const outcome = await within(
        Promise.resolve()
          .then(() => handlingDepth.exit(() => listener.fn(signal)))
          .then(
            () => null,
            (error: unknown) => error,
          ),
        timeoutMs,
        () =>
          new Error(
            `A signal listener of ${loaded.pluginId} for ${signal.name} did not finish within ${String(timeoutMs / 1000)} s`,
          ),
      );
      if (outcome !== null) {
        recordError(this.engine, pluginActor(loaded.pluginId), outcome, {
          projectId: signal.projectId,
          taskId: signal.taskId,
        });
      }
    }
  }

  /** Resolves once every listener and hook started so far has finished. */
  async settled(): Promise<void> {
    while (this.runs.size > 0) await Promise.all([...this.runs]);
  }

  /**
   * Runs a hook in the plugin directory with the event JSON on stdin, `FCTRY_URL` set, and for
   * an event in a chain of plugin events `FCTRY_EVENT_DEPTH`, which the `fctry` CLI sends back
   * so a hook's own calls continue the chain; rejects on a non-zero exit, a spawn error or the
   * 30 s timeout.
   */
  private async runHook(
    loaded: Loaded,
    hook: PluginHook,
    event: FactoryEvent,
    depth: number | undefined,
  ): Promise<void> {
    const config = await readHomeConfig(this.engine.home);
    const { promise, resolve, reject } = Promise.withResolvers<undefined>();
    const child = spawn(hook.run, {
      shell: true,
      cwd: loaded.dir,
      env: {
        ...process.env,
        FCTRY_URL: `http://127.0.0.1:${String(config.port)}`,
        ...(depth === undefined ? {} : { [EVENT_DEPTH_ENV]: String(depth) }),
      },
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

/** A manifest parsed from the bytes of a snapshot; `plugin_error` with the issue lines when it is invalid. */
function parseManifest(dir: string, snapshot: PluginSnapshot): PluginManifest {
  const file = join(dir, PLUGIN_MANIFEST_FILE);
  if (snapshot.manifest === null) throw new FctryError("not_found", `${file} does not exist`);
  let raw: unknown;
  try {
    raw = JSON.parse(snapshot.manifest.toString("utf8"));
  } catch (error) {
    throw new FctryError("plugin_error", `${file}: ${(error as Error).message}`);
  }
  const parsed = pluginManifestSchema.safeParse(raw);
  if (!parsed.success) {
    throw new FctryError("plugin_error", `${file} is not valid`, zodIssueLines(parsed.error));
  }
  return parsed.data;
}

/** The sentence for a plugin that needs a newer fctry. */
export function tooOld(manifest: PluginManifest, version: string): string {
  return `${manifest.name} needs fctry ${manifest.minFctryVersion ?? ""} or later; this is fctry ${version}. Update fctry to use it.`;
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
