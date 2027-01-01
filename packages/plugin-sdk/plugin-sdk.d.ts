/**
 * The types of a fctry plugin: its manifest, the server API `server.mjs` gets, the UI host and
 * properties a `ui.mjs` element gets, and the records both see. Self-contained, so it type-checks
 * a plugin anywhere: `fctry plugin scaffold` copies it into the plugin as `fctry-plugin-sdk.d.ts`,
 * and the published package ships it as `sdk/plugin-sdk.d.ts`. Use it from plain JavaScript:
 *
 *   // @ts-check
 *   /** @import { PluginServerApi } from "@fctry/plugin-sdk" *\/
 *   /** @param {PluginServerApi} fctry *\/
 *   export default function register(fctry) { ... }
 *
 * `fctry.z` is typed as zod v4 when `zod` can be resolved from the plugin directory
 * (`npm i -D zod`); otherwise it is `any`. The reference is the guide of the `create-plugin`
 * skill: `skill://core/create-plugin/guide.md` (`plugins/core/skills/create-plugin/guide.md`).
 */
declare module "@fctry/plugin-sdk" {
  import type * as zod from "zod/v4";

  // -------------------------------------------------------------------------------------------
  // Records
  // -------------------------------------------------------------------------------------------

  export type Theme = "paper" | "ink";
  export type TaskStatus = "active" | "paused" | "needs_human" | "done" | "cancelled";
  export type CheckResult = "pass" | "fail" | "skip";
  export type SessionRole = "worker" | "reviewer";
  export type PrState = "open" | "merged" | "closed";
  export type CiState = "passing" | "failing" | "pending" | "unknown";
  /** Who did something: a human at the UI or the CLI, an agent, fctry itself or a plugin. */
  export type Actor = "ui" | "cli" | "agent" | "system" | `plugin:${string}`;

  export type EventType =
    | "project.added"
    | "project.removed"
    | "task.created"
    | "task.started"
    | "task.stage_changed"
    | "task.status_changed"
    | "task.paused"
    | "task.continued"
    | "task.needs_human"
    | "task.resolved"
    | "task.overridden"
    | "task.cancelled"
    | "task.reopened"
    | "task.note"
    | "task.updated"
    | "spec.updated"
    | "spec.frozen"
    | "spec.criteria_changed"
    | "decision.added"
    | "decision.asked"
    | "decision.answered"
    | "gate.started"
    | "gate.check_finished"
    | "gate.finished"
    | "proof.recorded"
    | "proof.removed"
    | "review.submitted"
    | "finding.resolved"
    | "feedback.added"
    | "pr.updated"
    | "session.started"
    | "session.ended"
    | "agent.state_changed"
    | "agent.model_changed"
    | "plugin.loaded"
    | "plugin.error"
    | "plugin.event"
    | "correction.added"
    | "error.reported";

  /**
   * A plugin event, `<pluginId>.<name>` like `github.synced`: the `name` of a `plugin.event` a
   * plugin wrote with `fctry.emit`.
   */
  export type PluginEventName = `${string}.${string}`;
  /** What `on` and a hook wait for: an event type, a plugin event of another plugin, or `*`. */
  export type EventSubscription = EventType | PluginEventName | "*";

  /** What the web app signals without writing an event. */
  export type SignalName = "task.opened" | "board.opened";

  /** A signal as an `onSignal` listener gets it. */
  export interface PluginSignal {
    name: SignalName;
    /** ISO 8601 UTC. */
    ts: string;
    /** The opened task (`task.opened`); null for a board. */
    taskId: string | null;
    /** The task's project, or the board's; null for a board of every project. */
    projectId: string | null;
    /** The area of the task or the board. */
    area: string | null;
    /** The task's process, or the process the board shows. */
    process: string | null;
    actor: Actor;
  }

  /** One event of the factory's event log. */
  export interface FactoryEvent {
    id: number;
    /** ISO 8601 UTC. */
    ts: string;
    projectId: string | null;
    taskId: string | null;
    type: EventType;
    actor: Actor;
    /** The fields of the event type (`task.stage_changed`: `from`, `to`, `forced`). */
    data: Readonly<Record<string, unknown>>;
  }

  export interface Project {
    id: string;
    name: string;
    repoPath: string;
    defaultBranch: string;
    harness: string;
    settings: Readonly<Record<string, unknown>>;
    createdAt: string;
  }

  export interface Ticket {
    source: string;
    url?: string | undefined;
    externalId?: string | undefined;
    title: string;
    body: string;
    labels?: string[] | undefined;
  }

  export interface TaskPr {
    number: number;
    url: string;
    state: PrState;
    ci?: CiState | undefined;
    comments?: number | undefined;
    checks?: { name: string; state: CiState; url?: string | undefined }[] | undefined;
    conflicts?: boolean | undefined;
    behind?: number | undefined;
    /**
     * Open, not a draft and mergeable without a known block, with complete CI steps, conflicts
     * and staleness. A `pr.set` with new `ci`, `checks`, `conflicts` or `behind` but without
     * `mergeable` drops it.
     */
    mergeable?: boolean | undefined;
  }

  export interface Task {
    id: string;
    project_id: string;
    kind: string;
    /** `<plugin>/<process>`, like `core/build`. */
    process_id: string;
    stage: string;
    status: TaskStatus;
    automation_held?: boolean | undefined;
    title: string;
    priority: number;
    ticket: Ticket | null;
    input: Readonly<Record<string, unknown>> | null;
    spec_md: string | null;
    spec_frozen_hash: string | null;
    spec_frozen_at: string | null;
    worktree_path: string | null;
    branch: string | null;
    base_ref: string | null;
    pr: TaskPr | null;
    agent: { label: string; harness: string; readonly [key: string]: unknown } | null;
    fix_rounds: number;
    red_rounds: number;
    last_red_hash: string | null;
    needs_human_reason: string | null;
    parent_task_id: string | null;
    created_at: string;
    updated_at: string;
    started_at: string | null;
    finished_at: string | null;
  }

  export interface Stage {
    id: string;
    title: string;
    /** The card template or a plugin card id. */
    card: string;
    skill: string | null;
    readonly [key: string]: unknown;
  }

  export interface Transition {
    from: string;
    to: string;
    guards: string[];
    readonly [key: string]: unknown;
  }

  export interface Process {
    id: string;
    kind: string;
    title: string;
    idPrefix: string;
    stages: Stage[];
    transitions: Transition[];
    readonly [key: string]: unknown;
  }

  /** A record the guard context carries; see `task.get` for its fields. */
  export interface FactoryRecord {
    id: string;
    readonly [key: string]: unknown;
  }

  /** `task.get`: the task with its process, project, latest gate run and newest events. */
  export interface TaskDetail extends Task {
    process: Process;
    project: Project;
    area: string | null;
    gate: FactoryRecord | null;
    feedback: FactoryRecord[];
    /** The newest events of the task, newest first. */
    events: FactoryEvent[];
    /** The next step for an agent (`brief.next`). */
    next: string;
    /** The next step for a human. */
    humanNext: string;
    readonly [key: string]: unknown;
  }

  // -------------------------------------------------------------------------------------------
  // Manifest
  // -------------------------------------------------------------------------------------------

  interface SettingBase {
    /** camelCase, as `settings.get()` returns it. */
    key: string;
    label: string;
    help?: string | undefined;
    /** `project`: one value per project. */
    scope?: "project" | undefined;
  }

  export type PluginSetting =
    | (SettingBase & { type: "string"; default?: string | undefined })
    | (SettingBase & {
        type: "number";
        default?: number | undefined;
        min?: number | undefined;
        max?: number | undefined;
        integer?: boolean | undefined;
      })
    | (SettingBase & { type: "boolean"; default?: boolean | undefined })
    | (SettingBase & {
        type: "select";
        options: { value: string; label: string }[];
        default?: string | undefined;
      })
    | (SettingBase & { type: "secret" });

  export type PluginSettingValue = string | number | boolean | null;

  export interface PluginAction {
    id: string;
    title: string;
    appliesTo: { process: string; stages?: string[] | undefined };
    /** A shell command, a registered command name or the plugin's own launcher id for via agent. */
    run: string;
    via: "daemon" | "herdr" | "command" | "agent";
    confirm?: boolean | undefined;
    onSuccess?: { prState?: PrState | undefined } | undefined;
    /**
     * Where it is offered; `["card", "detail"]` without it. `["board"]` puts it at the top of
     * the board of `appliesTo.process`, run without a task (`via: "command"` only).
     */
    placement?: ("card" | "detail" | "board")[] | undefined;
  }

  /**
   * A button on the plugin's settings page: a human clicks it and runs `command`, a command of this
   * plugin registered with `human: true`, with the input `{}`. A returned object's string
   * `message` is shown under the button, otherwise `Done.`.
   */
  export interface PluginButton {
    /** `<pluginId>.<verb>`. */
    command: string;
    title: string;
    help?: string | undefined;
  }

  /** `fctry-plugin.json`. */
  export interface PluginManifest {
    schema: 1;
    id: string;
    name: string;
    version: string;
    description?: string | undefined;
    /** The oldest fctry the plugin runs on, like `0.2.0`. */
    minFctryVersion?: string | undefined;
    processes?: string[] | undefined;
    patches?: { process: string; readonly [key: string]: unknown }[] | undefined;
    gateChecks?:
      | { id: string; run: string; fix?: string | undefined; files?: string[] | undefined }[]
      | undefined;
    actions?: PluginAction[] | undefined;
    launchers?:
      { id: string; title: string; harness?: string | undefined; prompt: string }[] | undefined;
    hooks?: { on: EventSubscription; run: string }[] | undefined;
    server?: "server.mjs" | undefined;
    /** One managed runtime per plugin. These fields are public, per process and role. */
    agentRuntime?: { fields?: AgentOptionField[] | undefined } | undefined;
    ui?: "ui.mjs" | undefined;
    settings?: PluginSetting[] | undefined;
    buttons?: PluginButton[] | undefined;
    /** The plugin's own element on its settings page (Settings, Plugins), above the form of `settings`. */
    settingsPage?: { element: string } | undefined;
    cards?: Record<string, string> | undefined;
    views?: { id: string; title: string; element: string }[] | undefined;
    tabs?:
      | { id: string; title: string; element: string; processes?: string[] | undefined }[]
      | undefined;
    entrySkill?: true | undefined;
  }

  // -------------------------------------------------------------------------------------------
  // Server API (`server.mjs`)
  // -------------------------------------------------------------------------------------------

  type Zod = typeof zod;
  type ZodType = zod.ZodType;
  type ZodOutput<S> = S extends ZodType ? zod.output<S> : unknown;

  export type GuardResult = { ok: true } | { ok: false; reason: string };

  export interface GuardContext {
    task: Task;
    project: Project;
    process: Process;
    transition: Transition;
    actor: Actor;
    /** The parsed spec; null without one. */
    spec: Readonly<Record<string, unknown>> | null;
    /** The frozen criteria. */
    criteria: FactoryRecord[];
    changeKey: string | null;
    gate: FactoryRecord | null;
    proofs: FactoryRecord[];
    reviews: FactoryRecord[];
    feedback: FactoryRecord[];
    correctionRule: string | null;
  }

  export type GuardFn = (ctx: GuardContext) => GuardResult | Promise<GuardResult>;

  export interface GateContext {
    task: Task;
    project: Project;
    cwd: string;
    changeKey: string | null;
    changedFiles: string[];
    env: Readonly<Record<string, string>>;
    signal: AbortSignal;
  }

  export interface GateCheckOutcome {
    status: CheckResult;
    lines: string[];
    fix?: string;
  }

  export interface PluginCommand<S extends ZodType = ZodType> {
    /** `<pluginId>.<verb>`. */
    name: string;
    description: string;
    input: S;
    /** Also an MCP tool `<pluginId>_<verb>`. */
    mcp?: boolean;
    /** Only a human may run it. */
    human?: boolean;
    handler(input: ZodOutput<S>, ctx: { actor: string }): unknown;
  }

  export interface BriefNoteContext {
    task: Task;
    project: Project;
    role: SessionRole;
  }

  export interface PluginJob {
    id: string;
    everyMinutes: number;
    running: boolean;
    lastRunAt: string | null;
    lastDurationMs: number | null;
    lastError: string | null;
    nextRunAt: string | null;
  }

  export interface PluginJobContext {
    signal: AbortSignal;
    trigger: "schedule" | "manual";
  }

  export interface AgentOptionField {
    key: string;
    label: string;
    help?: string | undefined;
    required?: boolean | undefined;
    placeholder?: string | undefined;
  }

  /** Available after fctry has resolved the project's process, stage and role. */
  export interface PluginAgentContext {
    taskId: string;
    projectId: string;
    repoPath: string;
    role: SessionRole;
    stage: string;
    options: Readonly<Record<string, string>>;
  }

  /** Use a managed stdio adapter for ACP or Pi. Commands are argv, never shell text. */
  export interface PluginAgentAdapter {
    configure(input: PluginAgentContext): {
      kind: "acp" | "pi";
      command: readonly [string, ...string[]];
    };
  }

  export interface AgentPermission {
    requestId: string;
    title: string;
    options: { id: string; name: string; kind: string }[];
  }

  export type RuntimeEvent =
    | { type: "log"; kind: "message" | "tool" | "error" | "status"; text: string }
    | { type: "state"; state: "working" | "idle" | "blocked" | "unknown" }
    | { type: "model"; model?: string | undefined; effort?: string | undefined }
    | { type: "permission"; permission: AgentPermission }
    | { type: "resolved"; requestId: string }
    | { type: "exit"; error: string | null };
  export type Emit = (event: RuntimeEvent) => void;

  export interface RuntimeCapabilities {
    resume: boolean;
    streaming: boolean;
    steering: boolean;
    followUp: boolean;
    approvals: boolean;
    terminalAttach: boolean;
    interrupt: boolean;
    stop: boolean;
  }

  /** One handle per managed conversation. Never advance the task just because a turn ends. */
  export interface AgentHandle {
    sessionId: string | null;
    capabilities: RuntimeCapabilities;
    prompt(message: string): Promise<void>;
    interrupt(): Promise<void>;
    stop(): Promise<void>;
    steer?(message: string): Promise<void>;
    followUp?(message: string): Promise<void>;
    respond?(requestId: string, optionId: string): Promise<void>;
  }

  export interface PluginAgentStart extends PluginAgentContext {
    runId: string;
    name: string;
    label: string;
    cwd: string;
    home: string;
    /** Executable and arguments of this fctry installation. */
    cli: readonly string[];
    prompt: string;
    /** A previous conversation only on an explicit compatible resume. */
    sessionId?: string;
    /** Aborts an obsolete start. Verify again immediately before submitting a prompt. */
    signal: AbortSignal;
    beforePrompt?: () => void;
    canFollowUp?: () => boolean;
    onResponder?: (respond: NonNullable<AgentHandle["respond"]>) => void;
  }

  export interface PluginAgentProvider {
    start(input: PluginAgentStart, emit: Emit): Promise<AgentHandle>;
  }

  export type AgentRegistration = PluginAgentProvider | PluginAgentAdapter;

  export interface PluginServerApi {
    /** zod v4, to declare command inputs. */
    z: Zod;
    plugin: { id: string; version: string; dir: string };
    agents: {
      /** Declare agentRuntime in the manifest, then register once while loading the plugin. */
      register(provider: AgentRegistration): void;
      hasOpen(): boolean;
    };
    log(message: string, detail?: unknown): void;
    guards: { register(id: string, fn: GuardFn): void };
    gate: {
      register(check: { id: string; run(ctx: GateContext): Promise<GateCheckOutcome> }): void;
    };
    commands: {
      register<S extends ZodType>(def: PluginCommand<S>): void;
      unregister(name: string): void;
    };
    on(type: EventSubscription, fn: (event: FactoryEvent) => void | Promise<void>): void;
    /** Writes the plugin event `<pluginId>.<name>` for every other plugin's listeners and hooks. */
    emit(
      name: string,
      data?: Record<string, unknown>,
      where?: { taskId?: string; projectId?: string },
    ): FactoryEvent;
    /** `fn` runs when the web app signals `name`; at most once a minute per task or board. */
    onSignal(name: SignalName, fn: (signal: PluginSignal) => void | Promise<void>): void;
    onUnload(fn: () => void): void;
    kv: {
      get(key: string): unknown;
      set(key: string, value: unknown): void;
      delete(key: string): void;
      list(prefix?: string): string[];
    };
    call(command: string, input: unknown): Promise<unknown>;
    home: string;
    /** The daemon's address, `http://127.0.0.1:<port>`; a task page is `<url>/<area>/<task id>`. */
    url: string;
    error(code: "invalid_input" | "not_found" | "conflict", message: string): Error;
    brief: {
      register(fn: (ctx: BriefNoteContext) => string | null | Promise<string | null>): void;
    };
    settings: {
      get(projectId?: string): Record<string, PluginSettingValue>;
      set(values: Record<string, PluginSettingValue>, projectId?: string): void;
      onChange(fn: (change: { projectId: string | null; keys: string[] }) => void): void;
    };
    secrets: {
      get(key: string): string | undefined;
      set(key: string, value: string): void;
      delete(key: string): void;
      keys(): string[];
    };
    jobs: {
      register(
        id: string,
        options: { everyMinutes: number },
        fn: (ctx: PluginJobContext) => void | Promise<void>,
      ): void;
      unregister(id: string): void;
      run(id: string): Promise<PluginJob>;
    };
  }

  /** The default export of `server.mjs`. */
  export type PluginServerModule = (fctry: PluginServerApi) => void | Promise<void>;

  // -------------------------------------------------------------------------------------------
  // UI host (`ui.mjs`)
  // -------------------------------------------------------------------------------------------

  export type PluginElChild = Node | string | null | undefined | false;

  export type PluginElProps<K extends keyof HTMLElementTagNameMap> = {
    [P in Exclude<keyof HTMLElementTagNameMap[K], "style">]?:
      HTMLElementTagNameMap[K][P] | null | undefined;
  } & { style?: string | null | undefined } & Record<string, unknown>;

  export interface PluginUiHost {
    rpc(name: string, input: unknown): Promise<unknown>;
    navigate(path: string): void;
    theme: Theme;
    styles: CSSStyleSheet;
    el<K extends keyof HTMLElementTagNameMap>(
      tag: K,
      props?: PluginElProps<K> | null,
      ...children: PluginElChild[]
    ): HTMLElementTagNameMap[K];
    markdown(text: string): Promise<HTMLDivElement>;
    on(type: EventSubscription, fn: (event: FactoryEvent) => void): () => void;
    errorText(error: unknown): string;
  }

  /** The properties the host sets on a plugin element, again on every change. */
  export interface PluginElementProps {
    /** Cards and tabs. */
    task?: TaskDetail;
    /** Views and the settings page: the project selected in the sidebar, null for all projects. */
    project?: Project | null;
    fctry: PluginUiHost;
  }
}
