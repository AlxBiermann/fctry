import { z } from "zod";
import { resolveActionSchema, sessionRoleSchema, taskStatusSchema } from "../enums.ts";
import { factoryEventSchema } from "../events.ts";
import { kindSchema, pluginRefSchema, projectIdSchema, slugSchema, taskIdSchema } from "../ids.ts";
import { nonBlankSchema } from "../schemas/common.ts";
import { briefSchema } from "../schemas/brief.ts";
import { handoverBodySchema } from "../schemas/session.ts";
import {
  agentRefSchema,
  taskInputSchema,
  taskSchema,
  taskSummarySchema,
  ticketSchema,
} from "../schemas/task.ts";
import { taskDetailSchema } from "../schemas/views.ts";
import { commandGroup, defineCommand, textTable } from "./define.ts";

/** Longest `task.wait`. */
export const MAX_WAIT_MS = 50_000;
/** The newest events `task.get` returns; `task.events` pages the older ones. */
export const TASK_GET_EVENTS = 30;
/** The default and the largest page of `task.events`. */
export const TASK_EVENTS_PAGE = 50;
export const MAX_TASK_EVENTS_PAGE = 200;

const taskId = taskIdSchema.describe("The task id, for example B-14.");
const byId = z.strictObject({ id: taskId });
const roleField = sessionRoleSchema
  .optional()
  .describe(
    "The session role: reviewer only for an independent review; omitted, the role of the task's stage.",
  );
const agentField = agentRefSchema
  .optional()
  .describe(
    'The agent taking the session: its name and its harness program, for example {"label": "claude", "harness": "claude"}.',
  );

/** A task to create; `process` defaults from `kind` (the first enabled process of that kind, `core/*` first). */
const newTaskFields = {
  process: pluginRefSchema
    .optional()
    .describe("The process as <pluginId>/<id>, for example core/build; give it or kind."),
  kind: kindSchema
    .optional()
    .describe("The process kind (build, refine, review, maintain, ...); picks its first process."),
  title: nonBlankSchema.describe("The task title, one line."),
  ticket: ticketSchema
    .optional()
    .describe("Where the task came from; source and externalId make creation idempotent."),
  spec: z.string().optional().describe("The spec Markdown (Goal, Scope, Proof criteria)."),
  input: taskInputSchema
    .optional()
    .describe("Process-specific input as a JSON object, checked against the process's schema."),
  priority: z.int().optional().describe("Priority; lower comes first, 2 by default."),
};
const needsProcessOrKind = {
  error: "give process or kind",
  path: ["kind"],
};
const newTaskSchema = z
  .strictObject(newTaskFields)
  .refine((task) => task.process !== undefined || task.kind !== undefined, needsProcessOrKind);

/** `existed` is true when a non-cancelled task already had this ticket. */
const createdSchema = z.strictObject({ id: taskIdSchema, existed: z.boolean() });

const projectField = projectIdSchema.describe("The project id, as project.list returns it.");

export const taskCommands = commandGroup(
  defineCommand({
    name: "task.create",
    description:
      "Create a task in a project. Idempotent per ticket: a ticket whose source and externalId already exist on a task that is not cancelled returns that task with existed: true.",
    input: z
      .strictObject({ project: projectField, ...newTaskFields })
      .refine((task) => task.process !== undefined || task.kind !== undefined, needsProcessOrKind),
    output: createdSchema,
    text: (created) => created.id,
    mcp: true,
  }),
  defineCommand({
    name: "task.import",
    description: "Create several tasks in a project, with the same idempotence as task.create.",
    input: z.strictObject({
      project: projectField,
      tasks: z
        .array(newTaskSchema)
        .describe("The tasks to create, each like task.create's fields."),
    }),
    output: z.array(createdSchema),
    mcp: true,
  }),
  defineCommand({
    name: "task.list",
    description:
      "List tasks as summaries (no spec, no ticket body), oldest first, filtered by project, kind, process, stage or status. task.get has the whole task.",
    input: z.strictObject({
      project: projectField.optional(),
      kind: kindSchema.optional().describe("Only tasks of this kind."),
      process: pluginRefSchema.optional().describe("Only tasks of this process, <pluginId>/<id>."),
      stage: slugSchema.optional().describe("Only tasks in this stage id, for example building."),
      status: taskStatusSchema.optional().describe("Only tasks with this status."),
      limit: z
        .int()
        .positive()
        .optional()
        .describe("At most this many tasks: the newest ones, still listed oldest first."),
    }),
    output: z.array(taskSummarySchema),
    text: (tasks) =>
      textTable(
        ["id", "project", "stage", "status", "title"],
        tasks.map((task) => [task.id, task.project_id, task.stage, task.status, task.title]),
      ),
    mcp: true,
  }),
  defineCommand({
    name: "task.get",
    description: `Get a task with its process, sessions, handovers, feedback, its newest ${String(TASK_GET_EVENTS)} events (eventCount counts all; task.events pages older ones) and latest gate.`,
    input: byId,
    output: taskDetailSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "task.events",
    description:
      "Page a task's events, newest first: the page before an event id, and whether older ones exist.",
    input: z.strictObject({
      id: taskId,
      before: z
        .int()
        .positive()
        .optional()
        .describe("Only events with a lower id: the id of the oldest event already shown."),
      limit: z
        .int()
        .positive()
        .max(MAX_TASK_EVENTS_PAGE)
        .optional()
        .describe(
          `Events per page, ${String(TASK_EVENTS_PAGE)} by default, at most ${String(MAX_TASK_EVENTS_PAGE)}.`,
        ),
    }),
    output: z.strictObject({ events: z.array(factoryEventSchema), hasMore: z.boolean() }),
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "task.start",
    description:
      "Start work on a task: leaves a human-driven first stage, creates the worktree when the process wants one, opens a session and returns the brief. Refused for a task that needs a human.",
    input: z.strictObject({
      id: taskId,
      role: roleField,
      agent: agentField,
      cwd: z.string().optional().describe("The agent's current working directory, absolute."),
    }),
    output: briefSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "task.advance",
    description:
      "Move a task to the next stage. Without to, the first transition whose guards pass; with to, that transition or guard_failed with every failed reason.",
    input: z.strictObject({
      id: taskId,
      to: slugSchema
        .optional()
        .describe(
          "The stage id to move to, for example validating; omitted, the first that passes.",
        ),
    }),
    output: z.strictObject({
      id: taskIdSchema,
      from: z.string(),
      to: z.string(),
      status: taskStatusSchema,
    }),
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "task.pause",
    description:
      "Pause a task with a handover for the next agent. The task is found by id, else by the worktree containing cwd.",
    input: z.strictObject({
      id: taskId.optional(),
      cwd: z
        .string()
        .optional()
        .describe("A directory inside the task's worktree; finds the task when id is omitted."),
      sessionId: z
        .string()
        .optional()
        .describe("The session to end: brief.sessionId of task.start or task.continue."),
      handover: handoverBodySchema.describe(
        "What the next agent needs: summary, done, next, openQuestions and files.",
      ),
    }),
    output: z.strictObject({
      id: taskIdSchema,
      status: taskStatusSchema,
      handoverId: z.string(),
    }),
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "task.continue",
    description:
      "Continue a paused task (or an active one whose agent disappeared) and return the brief with the latest handover. Refused for a task that needs a human.",
    input: z.strictObject({ id: taskId, role: roleField, agent: agentField }),
    output: briefSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "task.wait",
    description:
      "Wait until the task has events after sinceEvent and return them; an empty list at the timeout (at most 50000 ms).",
    input: z.strictObject({
      id: taskId,
      sinceEvent: z
        .int()
        .nonnegative()
        .describe("Return events with a higher id: the id of the last event you saw, 0 for all."),
      timeoutMs: z
        .int()
        .nonnegative()
        .max(MAX_WAIT_MS)
        .describe(`How long to wait in milliseconds, at most ${String(MAX_WAIT_MS)}.`),
    }),
    output: z.strictObject({ events: z.array(factoryEventSchema) }),
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "task.update",
    description:
      "Change a task's title, priority, ticket, input or worktree fields; every change is written as a task.updated event. An agent registers a worktree it made itself (path, branch) only while the task has none, and fctry records its base ref; changing a recorded worktree or the base ref is a human's.",
    input: z.strictObject({
      id: taskId,
      title: nonBlankSchema.optional().describe("The new title, one line."),
      priority: z.int().optional().describe("The new priority; lower comes first."),
      ticket: ticketSchema.optional().describe("The ticket replacing the task's ticket."),
      input: taskInputSchema
        .optional()
        .describe("The process-specific input replacing the task's input, a JSON object."),
      worktree: z
        .strictObject({
          path: z.string().optional().describe("The worktree's absolute path."),
          branch: z.string().optional().describe("The branch checked out in the worktree."),
          baseRef: z
            .string()
            .optional()
            .describe(
              "The ref the change is measured against; humans only. For an agent's worktree fctry records the default branch (a pull request's base for a review).",
            ),
        })
        .optional()
        .describe(
          "The worktree to record: an agent only while the task has none (a project without fctry worktrees).",
        ),
    }),
    output: taskSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "task.note",
    description: "Add a note to a task's activity.",
    input: z.strictObject({ id: taskId, text: nonBlankSchema.describe("The note, plain text.") }),
    output: factoryEventSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "task.resolve",
    description:
      "Resolve a task that needs a human: retry sends it back to its agent stage, override advances past the guards, cancel cancels it.",
    input: z.strictObject({
      id: taskId,
      action: resolveActionSchema.describe("retry, override or cancel."),
      note: nonBlankSchema
        .optional()
        .describe("Why; with retry it becomes feedback for the agent."),
    }),
    output: taskSchema,
    mcp: false,
    human: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "task.override",
    description:
      "Move a task without checking transitions or guards. Automation stays off unless you choose continue. For humans only.",
    input: z
      .strictObject({
        id: taskId,
        stage: slugSchema.optional().describe("Any stage id of this task's process."),
        status: taskStatusSchema
          .optional()
          .describe("The target status. A stage alone sets active, or done for a terminal stage."),
        mode: z
          .enum(["move", "continue"])
          .optional()
          .describe("Move only (default), or continue with the target stage's automation."),
        note: nonBlankSchema
          .optional()
          .describe("Audit reason, also shown when a human is needed."),
        handover: nonBlankSchema.optional().describe("Summary for the next agent when pausing."),
        expected: z
          .strictObject({
            stage: slugSchema,
            status: taskStatusSchema,
            automationHeld: z.boolean(),
          })
          .optional()
          .describe("Only move if the task still matches this stage, status and automation hold."),
      })
      .refine(({ stage, status }) => stage !== undefined || status !== undefined, {
        error: "give stage or status",
      }),
    output: taskSchema,
    mcp: false,
    human: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "task.cancel",
    description:
      "Cancel a task that is not done or cancelled. Its worktree is removed when clean; the branch stays.",
    input: z.strictObject({
      id: taskId,
      note: z.string().optional().describe("Why the task is cancelled."),
    }),
    output: taskSchema,
    mcp: false,
    positional: ["id"],
  }),
  defineCommand({
    name: "task.reopen",
    description:
      "Reopen a cancelled task: it is active again in the first stage of its process, its rounds counted from zero.",
    input: byId,
    output: taskSchema,
    mcp: false,
    human: true,
    positional: ["id"],
  }),
);
