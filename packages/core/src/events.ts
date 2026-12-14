import { z } from "zod";
import type {
  AgentState,
  Area,
  GateTrigger,
  ProofKind,
  ResolveAction,
  SessionEndReason,
  SessionRole,
  TaskStatus,
  Verdict,
  DecisionKind,
  CiState,
  PrState,
} from "./enums.ts";
import type { Actor } from "./ids.ts";
import { actorSchema } from "./ids.ts";

/** The closed list of event types. */
export const EVENT_TYPES = [
  "project.added",
  "project.removed",
  "task.created",
  "task.started",
  "task.stage_changed",
  "task.status_changed",
  "task.paused",
  "task.continued",
  "task.needs_human",
  "task.resolved",
  "task.overridden",
  "task.cancelled",
  "task.reopened",
  "task.note",
  "task.updated",
  "spec.updated",
  "spec.frozen",
  "spec.criteria_changed",
  "decision.added",
  "decision.asked",
  "decision.answered",
  "gate.started",
  "gate.check_finished",
  "gate.finished",
  "proof.recorded",
  "proof.removed",
  "review.submitted",
  "finding.resolved",
  "feedback.added",
  "pr.updated",
  "session.started",
  "session.ended",
  "agent.state_changed",
  "agent.model_changed",
  "plugin.loaded",
  "plugin.error",
  "plugin.event",
  "correction.added",
  "error.reported",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];
export const eventTypeSchema = z.enum(EVENT_TYPES, { error: "must be a known event type" });

/** The first part of every core event type (`task`, `gate`, ...); no plugin event starts with one. */
const CORE_EVENT_NAMESPACES: ReadonlySet<string> = new Set(
  EVENT_TYPES.map((type) => type.split(".")[0] ?? type),
);

/** The name of a plugin event: `<pluginId>.<name>`, like `github.synced`. */
export type PluginEventName = `${string}.${string}`;
/** The part of a plugin event name after the plugin id, as `fctry.emit` takes it. */
export const PLUGIN_EVENT_LOCAL_PATTERN = /^[a-z][a-z0-9_]*$/;
/** A whole plugin event name; the plugin id part follows `PLUGIN_ID_PATTERN`. */
export const PLUGIN_EVENT_NAME_PATTERN = /^([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\.([a-z][a-z0-9_]*)$/;

/** Whether `name` is a plugin event name, not a core event type or a namespace of one. */
export function isPluginEventName(name: string): name is PluginEventName {
  const match = PLUGIN_EVENT_NAME_PATTERN.exec(name);
  return match !== null && !CORE_EVENT_NAMESPACES.has(match[1] ?? "");
}

export const pluginEventNameSchema = z
  .string()
  .refine(isPluginEventName, "expected a plugin event like github.synced");

/**
 * What a plugin listener or hook may wait for: an event type, a plugin event or every event.
 * A plugin event goes to every plugin but the one that emitted it.
 */
export const eventSubscriptionSchema = z.union(
  [z.enum([...EVENT_TYPES, "*"]), pluginEventNameSchema],
  {
    error: "must be an event type, a plugin event like github.synced, or *",
  },
);
export type EventSubscription = EventType | PluginEventName | "*";

/** Whether `event` is one a subscription to `on` receives. */
export function eventMatches(on: string, event: FactoryEvent): boolean {
  return (
    on === "*" ||
    on === event.type ||
    (event.type === "plugin.event" && on === event.data.name && isPluginEventName(on))
  );
}

/**
 * What the web app tells plugins without writing an event: a person opened a task's page, or a
 * board. Signals are not stored and reach only plugin `onSignal` listeners.
 */
export const SIGNAL_NAMES = ["task.opened", "board.opened"] as const;
export type SignalName = (typeof SIGNAL_NAMES)[number];
export const signalNameSchema = z.enum(SIGNAL_NAMES, {
  error: `must be one of ${SIGNAL_NAMES.join(", ")}`,
});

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
  area: Area | null;
  /** The task's process, or the process the board shows. */
  process: string | null;
  actor: Actor;
}

/** A gate check as `gate.check_finished` carries it (the shape of `GateCheckState`). */
export interface EventCheck {
  id: string;
  status: "pass" | "fail" | "skip" | "run" | "wait";
  lines: string[];
  fix: string | null;
  reason: string | null;
  durationMs: number | null;
}

/** A worktree field `task.updated` changed, with its value before and after. */
export interface WorktreeChange {
  field: "path" | "branch" | "baseRef";
  from: string | null;
  to: string | null;
}

/** How a `task.updated` came about: `task.update`, or the worktree fctry created for the task. */
export type TaskUpdateVia = "update" | "created";

/** The `data` of each event type. */
export interface EventDataMap {
  "project.added": { name: string; repoPath: string };
  "project.removed": { name: string };
  "task.created": {
    kind: string;
    process: string;
    stage: string;
    title: string;
    parentTaskId: string | null;
  };
  "task.started": { sessionId: string; role: SessionRole };
  /** `forced` when a human moved the task past its guards. */
  "task.stage_changed": { from: string; to: string; forced: boolean; override?: true };
  "task.status_changed": { from: TaskStatus; to: TaskStatus };
  "task.paused": { handoverId: string; summary: string; override?: true };
  /** A gate or human decision can continue without opening a session. */
  "task.continued": { sessionId: string | null; handoverId: string | null; override?: true };
  "task.needs_human": { reason: string; override?: true };
  "task.resolved": { action: ResolveAction; note: string | null };
  "task.overridden": {
    fromStage: string;
    fromStatus: TaskStatus;
    stage: string;
    status: TaskStatus;
    mode?: "move" | "continue";
    note: string | null;
    handoverId?: string | null;
  };
  "task.cancelled": { note: string | null; override?: true };
  /** A cancelled task is active again in `stage`, the first stage of its process. */
  "task.reopened": { stage: string };
  "task.note": { text: string };
  /**
   * `task.update` changed these fields (`title`, `priority`, `ticket`, `input`, `worktree.path`,
   * `worktree.branch`, `worktree.baseRef`), or fctry recorded the worktree it created; `worktree`
   * holds the old and new value of each changed worktree field.
   */
  "task.updated": { fields: string[]; worktree: WorktreeChange[]; via: TaskUpdateVia };
  "spec.updated": { valid: boolean };
  "spec.frozen": { hash: string };
  "spec.criteria_changed": { reason: string; hash: string };
  "decision.added": { decisionId: string; kind: DecisionKind };
  /** An open question waits for a human's answer (`decision.ask`). */
  "decision.asked": { decisionId: string; question: string };
  "decision.answered": { decisionId: string };
  "gate.started": { runId: string; trigger: GateTrigger; checks: string[] };
  "gate.check_finished": { runId: string; check: EventCheck };
  "gate.finished": { runId: string; green: boolean; failed: string[] };
  "proof.recorded": {
    proofId: string;
    criterionId: string | null;
    kind: ProofKind;
    passed: boolean;
  };
  /** A human removed a proof (`proof.remove`, or with its criterion); its files are gone. */
  "proof.removed": {
    proofId: string;
    criterionId: string | null;
    kind: ProofKind;
    passed: boolean;
    reason: string | null;
  };
  "review.submitted": { reviewId: string; round: number; verdict: Verdict; sessionId: string };
  "finding.resolved": { findingId: string; resolution: string };
  "feedback.added": { feedbackIds: string[] };
  "pr.updated": { number: number; state: PrState; ci: CiState | null; comments: number | null };
  "session.started": { sessionId: string; role: SessionRole; agentLabel: string | null };
  "session.ended": { sessionId: string; reason: SessionEndReason };
  "agent.state_changed": { name: string; from: AgentState | null; to: AgentState | null };
  /** A live run's agent reported another model or effort; `null` when it never reported one. */
  "agent.model_changed": {
    name: string;
    runId: string;
    model: string | null;
    effort: string | null;
  };
  "plugin.loaded": { pluginId: string; version: string };
  "plugin.error": { pluginId: string; message: string };
  /**
   * An event a plugin emitted with `fctry.emit`: `name` is `<pluginId>.<name>`, `data` the JSON
   * object it passed, `depth` how many plugin events led to it (0 when none did).
   */
  "plugin.event": {
    pluginId: string;
    name: PluginEventName;
    data: Record<string, unknown>;
    depth: number;
  };
  "correction.added": { correctionId: string; class: string; source: string };
  "error.reported": { errorId: string; source: string; message: string };
}

/** A row of `events`; `FactoryEvent` alone is the union over every type, discriminated by `type`. */
export type FactoryEvent<T extends EventType = EventType> = T extends EventType
  ? {
      id: number;
      ts: string;
      projectId: string | null;
      taskId: string | null;
      type: T;
      actor: Actor;
      data: EventDataMap[T];
    }
  : never;

/** An event before the store gives it an id and a timestamp. */
export type NewEvent<T extends EventType = EventType> = {
  [K in T]: {
    projectId: string | null;
    taskId: string | null;
    type: K;
    actor: Actor;
    data: EventDataMap[K];
  };
}[T];

/** Any event as it travels over `/api/events` and `task.wait` (data shape not checked). */
export const factoryEventSchema = z
  .strictObject({
    id: z.int().positive(),
    ts: z.string(),
    projectId: z.string().nullable(),
    taskId: z.string().nullable(),
    type: eventTypeSchema,
    actor: actorSchema,
    data: z.record(z.string(), z.unknown()),
  })
  .transform((event) => event as FactoryEvent);

export function isEventType<T extends EventType>(
  event: FactoryEvent,
  type: T,
): event is FactoryEvent<T> {
  return event.type === type;
}
