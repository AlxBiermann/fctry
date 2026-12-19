import type {
  Actor,
  AgentLog,
  AgentRun,
  AnyCommandDefinition,
  BriefNoteFn,
  CommandName,
  Correction,
  Decision,
  ErrorRecord,
  EventType,
  FactoryEvent,
  Feedback,
  Finding,
  GateCheckConfig,
  GateCheckOutcome,
  GateContext,
  GateRun,
  GuardContext,
  GuardFn,
  Handover,
  NewEvent,
  PluginRecord,
  Process,
  ProcessInfo,
  ProcessPatch,
  Project,
  Proof,
  Review,
  Session,
  SessionEndReason,
  SessionRole,
  StatsInput,
  Task,
  TaskStatus,
} from "@fctry/core";

export type { Actor } from "@fctry/core";

/** A command handler: `input` is already parsed with the command's input schema. */
export type Handler = (input: unknown, ctx: { actor: Actor; engine: Engine }) => unknown;

export interface EngineModule {
  name: string;
  handlers: Partial<Record<CommandName, Handler>>;
  start?(engine: Engine): void | Promise<void>;
  stop?(engine: Engine): void | Promise<void>;
  /** Runs after the transaction that wrote `event`; errors go to the `errors` table. */
  onEvent?(event: FactoryEvent, engine: Engine): void | Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// Store: one repository per table. Every write that changes state appends its event inside the
// same `transaction`. Timestamps are ISO 8601 UTC strings; ids of text-keyed rows are given by
// the store on insert (`New*` omits them).
// ---------------------------------------------------------------------------------------------

export interface MetaRepo {
  get(key: string): string | null;
  set(key: string, value: string): void;
  delete(key: string): void;
  /**
   * Increments `counter:<name>` (`counterKey`) and returns the new value, 1 the first time: task
   * numbers per id prefix (`B`) and the plugin enable order (`plugin-enable`).
   */
  nextCounter(name: string): number;
}

export interface ProjectRepo {
  get(id: string): Project | null;
  getByPath(repoPath: string): Project | null;
  list(): Project[];
  insert(project: Omit<Project, "createdAt">): Project;
  update(id: string, patch: Partial<Omit<Project, "id" | "createdAt">>): Project;
  /** Deletes the project and every row that belongs to it (tasks, events, sessions, ...). */
  delete(id: string): void;
}

export interface TaskFilter {
  projectId?: string;
  kind?: string;
  processId?: string;
  stage?: string;
  status?: TaskStatus | readonly TaskStatus[];
  parentTaskId?: string;
  /** At most this many tasks: the newest ones, still listed oldest first. */
  limit?: number;
}

/** A task row to insert: the store sets `created_at` and `updated_at`. */
export type NewTask = Omit<Task, "created_at" | "updated_at">;
/** Columns a handler may change; the store sets `updated_at`. */
export type TaskPatch = Partial<Omit<Task, "id" | "project_id" | "created_at" | "updated_at">>;

export interface TaskRepo {
  get(id: string): Task | null;
  list(filter?: TaskFilter): Task[];
  insert(task: NewTask): Task;
  update(id: string, patch: TaskPatch): Task;
  /** The task with this ticket on a status other than `cancelled`. */
  findByTicket(projectId: string, source: string, externalId: string): Task | null;
  /** The task whose `worktree_path` is `cwd` or a parent directory of it. */
  findByWorktree(cwd: string): Task | null;
}

export interface EventFilter {
  projectId?: string;
  taskId?: string;
  types?: readonly EventType[];
  /** ISO timestamp lower bound (inclusive). */
  from?: string;
}

export interface TaskEventFacts {
  enteredStageAt: string;
  lastEventAt: string;
  needsHumanAt: string | null;
}

export interface EventRepo {
  append(event: NewEvent): FactoryEvent;
  /** Events with an id above `id`, oldest first. */
  since(id: number, limit?: number): FactoryEvent[];
  /** A task's events with an id above `sinceId` (default 0), oldest first. */
  listByTask(taskId: string, sinceId?: number): FactoryEvent[];
  /** Last event, entry into the current stage and escalation, by event order. */
  taskFacts(ids: readonly string[]): Map<string, TaskEventFacts>;
  /** Last stage change or manual override. Event order also distinguishes moves in the same ms. */
  stageEntryId(taskId: string): number;
  /** The latest gate started after the current stage entry or override. */
  gateStartedHere(taskId: string, runId: string): boolean;
  /** The latest review's id only when it approved during the current stage visit. */
  approvalIdHere(taskId: string): string | null;
  /**
   * What changed after gate run `runId` started that it did not judge: a passing proof removed
   * (`proofs`), the frozen proof criteria changed (`criteria`). Both false for an unknown run.
   */
  changedSinceGate(taskId: string, runId: string): { proofs: boolean; criteria: boolean };
  /** At most `limit` of a task's events with an id below `before` (all without it), newest first. */
  pageByTask(taskId: string, limit: number, before?: number): FactoryEvent[];
  /** How many events a task has. */
  countByTask(taskId: string): number;
  list(filter?: EventFilter): FactoryEvent[];
  /** The highest event id; 0 when there is none. */
  latestId(): number;
}

export interface AgentRunRepo {
  get(id: string): AgentRun | null;
  latest(taskId: string, role?: SessionRole): AgentRun | null;
  list(filter?: { id?: string | undefined; project?: string | undefined }): AgentRun[];
  open(): AgentRun[];
  /**
   * The conversation a resume reopens: the newest run of the role that a runtime attached to. A
   * start that failed before attaching does not displace it.
   */
  conversation(taskId: string, role: SessionRole): AgentRun | null;
  /** Whether run `id` of the task and role is its conversation or a later start that never attached. */
  current(id: string, taskId: string, role: SessionRole): boolean;
  insert(run: AgentRun, identity: string): AgentRun;
  matches(id: string, identity: string): boolean;
  endedSession(sessionId: string): boolean;
  update(id: string, patch: Partial<AgentRun>): AgentRun;
  log(id: string, entry: AgentLog): void;
  logs(id: string): AgentLog[];
}

export interface SessionRepo {
  get(id: string): Session | null;
  insert(session: Omit<Session, "id" | "startedAt" | "endedAt" | "endReason">): Session;
  listByTask(taskId: string): Session[];
  /** Open sessions of a task, optionally of one role. */
  listOpen(taskId: string, role?: SessionRole): Session[];
  end(id: string, reason: SessionEndReason): Session;
}

export interface HandoverRepo {
  insert(handover: Omit<Handover, "id" | "createdAt" | "consumedAt">): Handover;
  latest(taskId: string): Handover | null;
  /** Newest first. */
  listByTask(taskId: string): Handover[];
  consume(id: string): Handover;
  /** Pick up a handover deferred by a sessionless continuation, once per task lifecycle. */
  consumeDeferred(taskId: string): Handover | null;
}

export interface GateRunRepo {
  get(id: string): GateRun | null;
  insert(run: Omit<GateRun, "id" | "startedAt">): GateRun;
  update(id: string, patch: Partial<Omit<GateRun, "id" | "taskId" | "startedAt">>): GateRun;
  latest(taskId: string): GateRun | null;
  /** The run of a task that has not finished; null when none. */
  running(taskId: string): GateRun | null;
  /** Newest first. */
  listByTask(taskId: string): GateRun[];
}

export interface ProofRepo {
  get(id: string): Proof | null;
  insert(proof: Omit<Proof, "id" | "createdAt"> & { id?: string }): Proof;
  delete(id: string): void;
  /** Newest first. */
  listByTask(taskId: string): Proof[];
}

export interface ReviewRepo {
  get(id: string): Review | null;
  insert(review: Omit<Review, "id" | "createdAt">): Review;
  /** Oldest first. */
  listByTask(taskId: string): Review[];
  latest(taskId: string): Review | null;
  updateFindings(id: string, findings: Finding[]): Review;
}

export interface FeedbackRepo {
  get(id: string): Feedback | null;
  insert(feedback: Omit<Feedback, "id" | "createdAt" | "resolvedAt">): Feedback;
  listByTask(taskId: string, filter?: { open?: boolean }): Feedback[];
  resolve(id: string): Feedback;
}

export interface DecisionRepo {
  get(id: string): Decision | null;
  /** `answeredAt` is the creation time when `answer` is given, else null (an open question). */
  insert(decision: Omit<Decision, "id" | "createdAt" | "answeredAt">): Decision;
  /** Newest first. */
  listByTask(taskId: string): Decision[];
  answer(id: string, answer: string): Decision;
}

export interface CorrectionRepo {
  get(id: string): Correction | null;
  insert(correction: Omit<Correction, "id" | "date">): Correction;
  list(filter?: { projectId?: string; taskId?: string; class?: string }): Correction[];
  update(id: string, patch: Partial<Pick<Correction, "class" | "rule">>): Correction;
  /** Sets `rule` on every correction of `cls`; returns how many rows changed. */
  setRule(cls: string, rule: string): number;
}

export interface ErrorRepo {
  get(id: string): ErrorRecord | null;
  insert(error: Omit<ErrorRecord, "id" | "ts" | "resolvedAt">): ErrorRecord;
  list(filter?: { projectId?: string; resolved?: boolean }): ErrorRecord[];
  resolve(id: string): ErrorRecord;
}

/**
 * Rows of `plugins`. Approval and enable order live in `meta` (see `pluginApprovedShaKey`,
 * `pluginApprovedVersionKey`, `pluginEnabledSeqKey` and `PLUGIN_ENABLE_COUNTER_KEY` in
 * `@fctry/core`): `plugin:<id>:approved-sha` holds `{"files": {path: sha256}}` of every file of
 * the plugin the approval covers, taken at approval (any difference resets `approved`, except for
 * a shipped plugin updated with fctry, whose approval moves to its new files);
 * `plugin:<id>:approved-version` holds the installed fctry version it was taken under;
 * `plugin:<id>:enabled-seq` holds the value of the monotonic counter `counter:plugin-enable` taken
 * when the plugin was enabled, which orders patch application.
 */
export interface PluginRepo {
  get(id: string): PluginRecord | null;
  list(): PluginRecord[];
  upsert(plugin: PluginRecord): PluginRecord;
  update(id: string, patch: Partial<Omit<PluginRecord, "id">>): PluginRecord;
  delete(id: string): void;
}

export interface PluginKvRepo {
  get(pluginId: string, key: string): unknown;
  set(pluginId: string, key: string, value: unknown): void;
  delete(pluginId: string, key: string): void;
  list(pluginId: string, prefix?: string): string[];
  clear(pluginId: string): void;
}

export interface Store {
  /** Runs `fn` in one SQLite transaction (nested calls join the outer one). */
  transaction<T>(fn: () => T): T;
  meta: MetaRepo;
  projects: ProjectRepo;
  tasks: TaskRepo;
  /** Read the rows needed by computeStats for this UTC window, including boundary events. */
  stats(period: Pick<StatsInput, "projectId" | "days" | "now">): StatsInput;
  events: EventRepo;
  agentRuns: AgentRunRepo;
  sessions: SessionRepo;
  handovers: HandoverRepo;
  gateRuns: GateRunRepo;
  proofs: ProofRepo;
  reviews: ReviewRepo;
  feedback: FeedbackRepo;
  decisions: DecisionRepo;
  corrections: CorrectionRepo;
  errors: ErrorRepo;
  plugins: PluginRepo;
  pluginKv: PluginKvRepo;
  close(): void;
}

// ---------------------------------------------------------------------------------------------
// Registries
// ---------------------------------------------------------------------------------------------

export interface ProcessRegistry {
  /** Global review limit for built-in build and fix tasks, including the first review. */
  defaultReviewRounds: number;
  /**
   * The process with the patches of enabled plugins applied, in enable order; a project plugin's
   * patches apply only when `projectId` is its project. `not_found` when unknown for the project.
   */
  effective(project: Project | string, processRef: string): Process;
  /** Every process visible to a project (all global ones when `projectId` is omitted). */
  list(projectId?: string): ProcessInfo[];
  /** Registers a plugin's process; a project plugin's process applies only to `projectId`. */
  add(pluginId: string, process: Process, projectId?: string): void;
  /** Replaces the patches a plugin applies; a project plugin passes its project. */
  setPatches(pluginId: string, patches: ProcessPatch[], projectId?: string): void;
  /** Drops every process and patch of a plugin. */
  removePlugin(pluginId: string): void;
}

export interface GuardRegistry {
  /** `id` is a built-in guard name or `<pluginId>:<id>`. */
  register(id: string, fn: GuardFn, pluginId?: string): void;
  /** Evaluates every guard (a throw or a plugin guard over 5 s fails closed); `reasons` of the failed ones in order. */
  evaluate(ids: readonly string[], ctx: GuardContext): Promise<{ ok: boolean; reasons: string[] }>;
  has(id: string): boolean;
  removePlugin(pluginId: string): void;
}

/** A gate check besides the project's `gate.json` checks. */
export type RegisteredGateCheck =
  | {
      /** `<pluginId>:<id>`. */
      id: string;
      pluginId: string;
      /** The project of a project plugin; null for every project. */
      projectId: string | null;
      kind: "command";
      config: GateCheckConfig;
    }
  | {
      id: string;
      pluginId: string;
      projectId: string | null;
      kind: "function";
      run(ctx: GateContext): Promise<GateCheckOutcome>;
    };

export interface GateCheckRegistry {
  register(check: RegisteredGateCheck): void;
  /** Manifest checks first, then in-process checks, each in registration order. */
  list(projectId: string): RegisteredGateCheck[];
  removePlugin(pluginId: string): void;
}

/** A plugin's note for the brief of `task.start` and `task.continue`. */
export interface RegisteredBriefNote {
  pluginId: string;
  /** The project of a project plugin; null for every project. */
  projectId: string | null;
  fn: BriefNoteFn;
}

export interface BriefNoteRegistry {
  register(note: RegisteredBriefNote): void;
  /** The notes that apply to a project, in registration order. */
  list(projectId: string): RegisteredBriefNote[];
  removePlugin(pluginId: string): void;
}

/** A command a plugin registered (`<pluginId>.<verb>`). */
export interface RegisteredCommand {
  pluginId: string;
  definition: AnyCommandDefinition;
  handler: Handler;
}

export interface CommandRegistry {
  register(command: RegisteredCommand): void;
  get(name: string): RegisteredCommand | null;
  /** Plugin commands in registration order. */
  list(): RegisteredCommand[];
  /** Drops one command of a plugin; nothing happens when the plugin has no such command. */
  remove(pluginId: string, name: string): void;
  removePlugin(pluginId: string): void;
  /**
   * Calls `fn` after every `register`, and after a `remove` or `removePlugin` that removed at
   * least one command (the `/mcp` route rebuilds its tool list); returns the unsubscribe function.
   */
  onChange(fn: () => void): () => void;
}

export interface Engine {
  home: string;
  /** The built-in `core` plugin directory. */
  corePluginDir: string;
  version: string;
  store: Store;
  processes: ProcessRegistry;
  guards: GuardRegistry;
  gateChecks: GateCheckRegistry;
  briefNotes: BriefNoteRegistry;
  /** Commands plugins registered; the built-in ones come from the core `definitions`. */
  commands: CommandRegistry;
  /**
   * The materialised skill tree: `rebuild` rewrites `<home>/run/skills/<pluginId>/<skillName>/`
   * by copying (never symlinking) the `skills/` directories of the enabled plugins, writes the
   * ids of those with an entry skill to `<home>/run/entry-skills.json`, and reports whether
   * either changed; `onChange` listeners run after a rebuild that changed something (the `/mcp`
   * route reloads its catalog and sends `resourcesChanged` and `promptsChanged`).
   */
  skills: {
    rebuild(): Promise<{ changed: boolean }>;
    onChange(fn: () => void): () => void;
  };
  /**
   * Parses `input` with the command's schema (`invalid_input`), refuses `human` commands for
   * other actors (`forbidden_actor`), runs the handler, and wraps any other throw as `internal`.
   */
  invoke(name: string, input: unknown, actor: Actor): Promise<unknown>;
  /** Appends the event (inside the caller's transaction when there is one) and notifies after commit. */
  emit(event: NewEvent): FactoryEvent;
  subscribe(fn: (event: FactoryEvent) => void): () => void;
  close(): Promise<void>;
}

export interface CreateEngineOptions {
  home: string;
  corePluginDir: string;
  modules: EngineModule[];
  /** The fctry version reported by `/api/health` and `settings.get`; defaults to the package version. */
  version?: string;
}

export type CreateEngine = (opts: CreateEngineOptions) => Promise<Engine>;
