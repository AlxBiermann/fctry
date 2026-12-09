import { z } from "zod";
import { resolveActionSchema, sessionRoleSchema, taskStatusSchema } from "../enums.ts";
import { factoryEventSchema } from "../events.ts";
import { kindSchema, pluginRefSchema, projectIdSchema, slugSchema, taskIdSchema } from "../ids.ts";
import { nonBlankSchema } from "../schemas/common.ts";
import { briefSchema } from "../schemas/brief.ts";
import { handoverBodySchema } from "../schemas/session.ts";
import { agentRefSchema, taskInputSchema, taskSchema, ticketSchema } from "../schemas/task.ts";
import { taskDetailSchema } from "../schemas/views.ts";
import { commandGroup, defineCommand } from "./define.ts";

/** Longest `task.wait`. */
export const MAX_WAIT_MS = 50_000;

const byId = z.strictObject({ id: taskIdSchema });

/** A task to create; `process` defaults from `kind` (the first enabled process of that kind, `core/*` first). */
const newTaskFields = {
  process: pluginRefSchema.optional(),
  kind: kindSchema.optional(),
  title: nonBlankSchema,
  ticket: ticketSchema.optional(),
  /** Spec Markdown. */
  spec: z.string().optional(),
  input: taskInputSchema.optional(),
  priority: z.int().optional(),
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

export const taskCommands = commandGroup(
  defineCommand({
    name: "task.create",
    description:
      "Create a task in a project. Idempotent per ticket: a ticket whose source and externalId already exist on a task that is not cancelled returns that task with existed: true.",
    input: z
      .strictObject({ project: projectIdSchema, ...newTaskFields })
      .refine((task) => task.process !== undefined || task.kind !== undefined, needsProcessOrKind),
    output: createdSchema,
    text: (created) => created.id,
    mcp: true,
  }),
  defineCommand({
    name: "task.import",
    description: "Create several tasks in a project, with the same idempotence as task.create.",
    input: z.strictObject({ project: projectIdSchema, tasks: z.array(newTaskSchema) }),
    output: z.array(createdSchema),
    mcp: true,
  }),
  defineCommand({
    name: "task.list",
    description: "List tasks, filtered by project, kind, process, stage or status.",
    input: z.strictObject({
      project: projectIdSchema.optional(),
      kind: kindSchema.optional(),
      process: pluginRefSchema.optional(),
      stage: slugSchema.optional(),
      status: taskStatusSchema.optional(),
    }),
    output: z.array(taskSchema),
    mcp: true,
  }),
  defineCommand({
    name: "task.get",
    description:
      "Get a task with its process, sessions, handovers, feedback, events and latest gate.",
    input: byId,
    output: taskDetailSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "task.start",
    description:
      "Start work on a task: leaves a human-driven first stage, creates the worktree when the process wants one, opens a session and returns the brief.",
    input: z.strictObject({
      id: taskIdSchema,
      role: sessionRoleSchema.optional(),
      agent: agentRefSchema.optional(),
      cwd: z.string().optional(),
    }),
    output: briefSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "task.advance",
    description:
      "Move a task to the next stage. Without to, the first transition whose guards pass; with to, that transition or guard_failed with every failed reason.",
    input: z.strictObject({ id: taskIdSchema, to: slugSchema.optional() }),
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
      id: taskIdSchema.optional(),
      cwd: z.string().optional(),
      sessionId: z.string().optional(),
      handover: handoverBodySchema,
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
      "Continue a paused task (or an active one whose agent disappeared) and return the brief with the latest handover.",
    input: z.strictObject({
      id: taskIdSchema,
      role: sessionRoleSchema.optional(),
      agent: agentRefSchema.optional(),
    }),
    output: briefSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "task.wait",
    description:
      "Wait until the task has events after sinceEvent and return them; an empty list at the timeout (at most 50000 ms).",
    input: z.strictObject({
      id: taskIdSchema,
      sinceEvent: z.int().nonnegative(),
      timeoutMs: z.int().nonnegative().max(MAX_WAIT_MS),
    }),
    output: z.strictObject({ events: z.array(factoryEventSchema) }),
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "task.update",
    description: "Change a task's title, priority, ticket, input or worktree fields.",
    input: z.strictObject({
      id: taskIdSchema,
      title: nonBlankSchema.optional(),
      priority: z.int().optional(),
      ticket: ticketSchema.optional(),
      input: taskInputSchema.optional(),
      worktree: z
        .strictObject({
          path: z.string().optional(),
          branch: z.string().optional(),
          baseRef: z.string().optional(),
        })
        .optional(),
    }),
    output: taskSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "task.note",
    description: "Add a note to a task's activity.",
    input: z.strictObject({ id: taskIdSchema, text: nonBlankSchema }),
    output: factoryEventSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "task.resolve",
    description:
      "Resolve a task that needs a human: retry sends it back to its agent stage, override advances past the guards, cancel cancels it.",
    input: z.strictObject({
      id: taskIdSchema,
      action: resolveActionSchema,
      note: nonBlankSchema.optional(),
    }),
    output: taskSchema,
    mcp: false,
    human: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "task.cancel",
    description: "Cancel a task. Its worktree is removed when clean; the branch stays.",
    input: z.strictObject({ id: taskIdSchema, note: z.string().optional() }),
    output: taskSchema,
    mcp: false,
    positional: ["id"],
  }),
);
