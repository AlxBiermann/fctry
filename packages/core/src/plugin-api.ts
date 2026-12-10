import type { ZodType } from "zod";
import type * as zodV4 from "zod/v4";
import type { CheckResult, SessionRole, Theme } from "./enums.ts";
import type { EventType, FactoryEvent } from "./events.ts";
import type { Actor } from "./ids.ts";
import type { GateRun } from "./schemas/gate.ts";
import type { Process, Transition } from "./schemas/process.ts";
import type { Project } from "./schemas/project.ts";
import type { Proof } from "./schemas/proof.ts";
import type { Feedback } from "./schemas/records.ts";
import type { Review } from "./schemas/review.ts";
import type { ProofCriterion, SpecParseResult } from "./schemas/spec.ts";
import type { Task } from "./schemas/task.ts";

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

export interface PluginCommand {
  /** `<pluginId>.<verb>`; any other name makes the registration throw. */
  name: string;
  description: string;
  input: ZodType;
  mcp?: boolean;
  /** Only a human (`ui` or `cli`) may run it; any other actor gets `forbidden_actor`. */
  human?: boolean;
  handler(input: unknown, ctx: { actor: string }): unknown;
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

/** The argument of a plugin's `server.mjs` default export. */
export interface PluginServerApi {
  z: typeof zodV4;
  plugin: { id: string; version: string; dir: string };
  log(message: string, detail?: unknown): void;
  guards: { register(id: string, fn: GuardFn): void };
  gate: { register(check: PluginGateCheck): void };
  commands: {
    register(def: PluginCommand): void;
    /**
     * Drops a command this plugin registered. An action with `via: "command"` that names it is
     * no longer offered, so a plugin switches an optional action on and off with these two.
     */
    unregister(name: string): void;
  };
  on(type: EventType | "*", fn: (event: FactoryEvent) => void | Promise<void>): void;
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
  /** An error for `throw`: reported as `<code>: <message>` and never written to the errors table. */
  error(code: "invalid_input" | "not_found" | "conflict", message: string): Error;
  /** `fn` runs for every `task.start` and `task.continue`; a non-blank string becomes a note of the brief. */
  brief: { register(fn: BriefNoteFn): void };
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

/** The `fctry` property the web app sets on every plugin element. */
export interface PluginUiHost {
  rpc(name: string, input: unknown): Promise<unknown>;
  navigate(path: string): void;
  theme: Theme;
  /** The primitive classes `lamp`, `verdict`, `kv`, `panel`, `button` for `adoptedStyleSheets`. */
  styles: CSSStyleSheet;
}

/** Properties the host sets on a plugin element, again on every change. */
export interface PluginElementProps {
  /** The `task.get` result (cards and tabs). */
  task?: unknown;
  /** The project (views). */
  project?: Project | null;
  fctry: PluginUiHost;
}
