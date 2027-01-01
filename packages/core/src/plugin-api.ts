import type { ZodType, output } from "zod";
import type * as zodV4 from "zod/v4";
import type { AgentRegistration } from "./agent-provider.ts";
import type { CheckResult, SessionRole, Theme } from "./enums.ts";
import type { EventSubscription, FactoryEvent, PluginSignal, SignalName } from "./events.ts";
import type { Actor } from "./ids.ts";
import type { GateRun } from "./schemas/gate.ts";
import type { PluginJob, PluginSettingValue } from "./schemas/plugin.ts";
import type { Process, Transition } from "./schemas/process.ts";
import type { Project } from "./schemas/project.ts";
import type { Proof } from "./schemas/proof.ts";
import type { Feedback } from "./schemas/records.ts";
import type { Review } from "./schemas/review.ts";
import type { ProofCriterion, SpecParseResult } from "./schemas/spec.ts";
import type { Task } from "./schemas/task.ts";
import type { TaskDetail } from "./schemas/views.ts";

/** A guard's verdict; `reason` is one sentence shown verbatim in the UI and tool errors. */
export type GuardResult = { ok: true } | { ok: false; reason: string };

/** Everything a guard may read: the task loaded once, so built-in guards stay pure. */
export interface GuardContext {
  task: Task;
  project: Project;
  /** The effective process of the task. */
  process: Process;
  /** The transition being taken. */
  transition: Transition;
  actor: Actor;
  /** The task's spec parsed; null when it has none. */
  spec: SpecParseResult | null;
  /** The frozen criteria (empty when the spec is not frozen). */
  criteria: ProofCriterion[];
  /** The change key of the worktree now; null without a worktree. */
  changeKey: string | null;
  /** The latest gate run; null when none ran. */
  gate: GateRun | null;
  proofs: Proof[];
  /** Every review round, oldest first. */
  reviews: Review[];
  feedback: Feedback[];
  /** The rule of the correction class of a `core/improve` task; null when none or no class. */
  correctionRule: string | null;
}

export type GuardFn = (ctx: GuardContext) => GuardResult | Promise<GuardResult>;

/** What an in-process gate check receives. */
export interface GateContext {
  task: Task;
  project: Project;
  /** Where checks run: the worktree, else the repository. */
  cwd: string;
  changeKey: string | null;
  changedFiles: string[];
  /** The scrubbed env checks run with. */
  env: Readonly<Record<string, string>>;
  /** Aborted when the gate budget is exceeded. */
  signal: AbortSignal;
}

export interface GateCheckOutcome {
  status: CheckResult;
  lines: string[];
  fix?: string;
}

export interface PluginGateCheck {
  id: string;
  run(ctx: GateContext): Promise<GateCheckOutcome>;
}

export interface PluginCommand<S extends ZodType = ZodType> {
  /** `<pluginId>.<verb>`; any other name makes the registration throw. */
  name: string;
  description: string;
  /** Parsed before `handler` runs; a failure is `invalid_input` with the issue lines. */
  input: S;
  mcp?: boolean;
  /** Only a human (`ui` or `cli`) may run it; any other actor gets `forbidden_actor`. */
  human?: boolean;
  handler(input: output<S>, ctx: { actor: string }): unknown;
}

export interface PluginKv {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  delete(key: string): void;
  list(prefix?: string): string[];
}

/** What a brief note function receives: the task being started or continued. */
export interface BriefNoteContext {
  task: Task;
  project: Project;
  role: SessionRole;
}

export type BriefNoteFn = (ctx: BriefNoteContext) => string | null | Promise<string | null>;

/**
 * The plugin's declared settings (`settings` in the manifest), validated on every write. A
 * secret-typed setting is read here in plain text; commands only ever say whether it is set.
 */
export interface PluginSettings {
  /**
   * Every declared setting: the stored value, else the default, else null. A `scope: "project"`
   * setting has the value of `projectId`; without `projectId` it has its default.
   */
  get(projectId?: string): Record<string, PluginSettingValue>;
  /**
   * Stores the given keys (null clears one), the project-scoped ones for `projectId`. Throws
   * `invalid_input` for an unknown key, a wrong type, a value out of range, a project setting
   * without `projectId` or a plugin setting with one; nothing is stored then.
   */
  set(values: Record<string, PluginSettingValue>, projectId?: string): void;
  /** `fn` runs after every change, from the settings page or from `set`, with the changed keys. */
  onChange(fn: (change: { projectId: string | null; keys: string[] }) => void): void;
}

/** Secrets of the plugin, in a file only the owner can read (mode 0600); never in `plugin_kv`. */
export interface PluginSecrets {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
  delete(key: string): void;
  /** The keys, never the values. */
  keys(): string[];
}

/** What a job function receives. */
export interface PluginJobContext {
  /** Aborted when the job runs past `PLUGIN_JOB_TIMEOUT_MS` or the plugin unloads. */
  signal: AbortSignal;
  /** `schedule` for an automatic run, `manual` for `plugin.run` or `jobs.run`. */
  trigger: "schedule" | "manual";
}

export type PluginJobFn = (ctx: PluginJobContext) => void | Promise<void>;

export interface PluginJobs {
  /**
   * Runs `fn` every `everyMinutes` minutes, counted from the end of the last run (persisted, so a
   * daemon restart keeps the rhythm) and never sooner than `PLUGIN_JOB_FIRST_DELAY_MS` after the
   * plugin loaded; `everyMinutes: 0` runs it only on request. A job never overlaps itself. A
   * failure is the job's `lastError` and, when its message is new, an error row. Registering an
   * id again replaces the job and keeps its history.
   */
  register(id: string, options: { everyMinutes: number }, fn: PluginJobFn): void;
  unregister(id: string): void;
  /** Runs a job now, or joins the run in flight, and resolves with its state afterwards. */
  run(id: string): Promise<PluginJob>;
}

/** The argument of a plugin's `server.mjs` default export. */
export interface PluginServerApi {
  z: typeof zodV4;
  plugin: { id: string; version: string; dir: string };
  log(message: string, detail?: unknown): void;
  guards: { register(id: string, fn: GuardFn): void };
  gate: { register(check: PluginGateCheck): void };
  /** One agent runtime per server plugin, published only once loading succeeds. */
  agents: {
    register(provider: AgentRegistration): void;
    /** Includes in-progress starts and runs waiting to reconnect. */
    hasOpen(): boolean;
  };
  commands: {
    register<S extends ZodType>(def: PluginCommand<S>): void;
    /**
     * Drops a command this plugin registered. An action with `via: "command"` that names it is
     * no longer offered, so a plugin switches an optional action on and off with these two.
     */
    unregister(name: string): void;
  };
  /**
   * `fn` runs after each event of `type` was committed, outside the engine's dispatch: events
   * reach one plugin in order, but a listener that takes longer than `PLUGIN_LISTENER_TIMEOUT_MS`
   * is recorded as a plugin error and the next event goes on without it. `type` is an event type,
   * a plugin event of another plugin (`github.synced`) or `*`; anything else throws.
   */
  on(type: EventSubscription, fn: (event: FactoryEvent) => void | Promise<void>): void;
  /**
   * Writes the event `plugin.event` with the name `<pluginId>.<name>` (`name` like `synced`) and
   * `data` (a JSON object of at most `PLUGIN_EVENT_DATA_CAP_BYTES`), for the task `where.taskId`
   * or the project `where.projectId`. Every other plugin's listeners and hooks for that name get
   * it; this plugin's do not. An emit from a listener of a plugin event is one level deeper; past
   * `PLUGIN_EVENT_MAX_DEPTH` it throws, so plugins cannot trigger each other forever.
   */
  emit(
    name: string,
    data?: Record<string, unknown>,
    where?: { taskId?: string; projectId?: string },
  ): FactoryEvent<"plugin.event">;
  /**
   * `fn` runs when the web app signals `name`: `task.opened` when a person opens a task's page,
   * `board.opened` when they open a board. A signal is not stored; it reaches one plugin at most
   * once per `PLUGIN_SIGNAL_THROTTLE_MS` for the same task (or board), and a listener that takes
   * longer than `PLUGIN_SIGNAL_TIMEOUT_MS` is recorded as a plugin error.
   */
  onSignal(name: SignalName, fn: (signal: PluginSignal) => void | Promise<void>): void;
  /**
   * Runs `fn` when the plugin is unloaded (disabled, reloaded, removed, or the daemon stops).
   * Stop timers and close connections here: nothing else ends them.
   */
  onUnload(fn: () => void): void;
  kv: PluginKv;
  /** Runs a registry command as actor `plugin:<id>`. */
  call(command: string, input: unknown): Promise<unknown>;
  /** The fctry home directory (`~/.fctry`); a plugin keeps its own files below it. */
  home: string;
  /**
   * The daemon's address, `http://127.0.0.1:<port>`, as hooks get it in `FCTRY_URL`; a task
   * page is `<url>/<area>/<task id>`. Read when the plugin loads.
   */
  url: string;
  /** An error for `throw`: reported as `<code>: <message>` and never written to the errors table. */
  error(code: "invalid_input" | "not_found" | "conflict", message: string): Error;
  /** `fn` runs for every `task.start` and `task.continue`; a non-blank string becomes a note of the brief. */
  brief: { register(fn: BriefNoteFn): void };
  settings: PluginSettings;
  secrets: PluginSecrets;
  jobs: PluginJobs;
}

/** The default export of `server.mjs`. */
export type PluginServerModule = (fctry: PluginServerApi) => void | Promise<void>;

/** How long a plugin guard may take before it fails closed. */
export const PLUGIN_GUARD_TIMEOUT_MS = 5_000;
/** How long a hook may run. */
export const PLUGIN_HOOK_TIMEOUT_MS = 30_000;
/** How long a `via: "daemon"` action may run. */
export const PLUGIN_ACTION_TIMEOUT_MS = 120_000;
/** How long the UI waits for a plugin element to be defined before it shows the fallback. */
export const PLUGIN_ELEMENT_TIMEOUT_MS = 3_000;
/** How long a brief note function may take before its note is left out. */
export const PLUGIN_BRIEF_NOTE_TIMEOUT_MS = 2_000;
/** How long an `on` listener may take before it is recorded as an error and skipped. */
export const PLUGIN_LISTENER_TIMEOUT_MS = 10_000;
/** How long an `onSignal` listener may take before it is recorded as an error. */
export const PLUGIN_SIGNAL_TIMEOUT_MS = 60_000;
/** A signal reaches a plugin at most once in this window for the same task or board. */
export const PLUGIN_SIGNAL_THROTTLE_MS = 60_000;
/** How many plugin events may lead to one another (`plugin.event` `depth` 0 to this). */
export const PLUGIN_EVENT_MAX_DEPTH = 3;
/** The largest `data` of a plugin event, as JSON. */
export const PLUGIN_EVENT_DATA_CAP_BYTES = 16_384;
/**
 * How a hook's call back to fctry continues the chain of plugin events its event belongs to:
 * the hook gets the depth in this environment variable, the `fctry` CLI sends it back in the
 * request header.
 */
export const EVENT_DEPTH_ENV = "FCTRY_EVENT_DEPTH";
export const EVENT_DEPTH_HEADER = "x-fctry-event-depth";
/** How long one run of a job may take before its signal aborts and the run counts as failed. */
export const PLUGIN_JOB_TIMEOUT_MS = 600_000;
/** The earliest a job runs by itself after its plugin loaded. */
export const PLUGIN_JOB_FIRST_DELAY_MS = 5_000;

/** A child `el` appends: a node or text; null, undefined and false are left out. */
export type PluginElChild = Node | string | null | undefined | false;

/**
 * The properties `el` sets: an element property where the element has it (`className`,
 * `textContent`, `onclick`, `disabled`), an attribute otherwise (`data-*`, `aria-*`, `role`);
 * `style` takes the CSS text. A null or undefined value is left out.
 */
export type PluginElProps<K extends keyof HTMLElementTagNameMap> = {
  [P in Exclude<keyof HTMLElementTagNameMap[K], "style">]?:
    HTMLElementTagNameMap[K][P] | null | undefined;
} & { style?: string | null | undefined } & Record<string, unknown>;

/** The `fctry` property the web app sets on every plugin element. */
export interface PluginUiHost {
  /**
   * Runs a registry command (plugin commands included) as the human at the UI. `plugin.approve`
   * is refused: a plugin cannot approve itself or another plugin.
   */
  rpc(name: string, input: unknown): Promise<unknown>;
  navigate(path: string): void;
  theme: Theme;
  /**
   * The shared classes for `adoptedStyleSheets`: `lamp`, `verdict`, `kv`, `panel`, `button`, the
   * form primitives `field`, `label`, `control`, `select`, `check`, `error`, `meta`, `mono`, and
   * `md` for the output of `markdown`.
   */
  styles: CSSStyleSheet;
  /** Creates an element with `props` and `children` (see `PluginElProps`). */
  el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    props?: PluginElProps<K> | null,
    ...children: PluginElChild[]
  ): HTMLElementTagNameMap[K];
  /**
   * Markdown (CommonMark and GFM) as a sanitised `div.md`, through the app's own renderer: raw
   * HTML is dropped, links other than http, https and mailto are plain text, the others open in
   * a new tab, and images show their alt text.
   */
  markdown(text: string): Promise<HTMLDivElement>;
  /**
   * `fn` runs for each event of `type` (an event type, a plugin event like `github.synced`, or
   * `*`) the page receives; returns the function that stops it.
   */
  on(type: EventSubscription, fn: (event: FactoryEvent) => void): () => void;
  /** The sentence the app shows for a failed call (`code: message` becomes the message). */
  errorText(error: unknown): string;
}

/** Properties the host sets on a plugin element, again on every change. */
export interface PluginElementProps {
  /** The `task.get` result (cards and tabs). */
  task?: TaskDetail;
  /** The project selected in the sidebar, null for all projects (views and the settings page). */
  project?: Project | null;
  fctry: PluginUiHost;
}
