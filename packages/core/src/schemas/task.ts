import { z } from "zod";
import {
  agentStateSchema,
  ciStateSchema,
  prStateSchema,
  semverBumpSchema,
  sessionRoleSchema,
  stageDriverSchema,
  taskStatusSchema,
} from "../enums.ts";
import { kindSchema, pluginRefSchema, projectIdSchema, slugSchema, taskIdSchema } from "../ids.ts";
import { agentRuntimeIdSchema } from "./agent-run.ts";
import {
  jsonObjectSchema,
  nonBlankSchema,
  nonNegativeIntSchema,
  positiveIntSchema,
  timestampSchema,
} from "./common.ts";

/**
 * Where a task came from. `source` is free text (`github:owner/repo#12`, `linear:ABC-1`,
 * `manual`); `(project, source, externalId)` makes `task.create` and `task.import` idempotent.
 */
export const ticketSchema = z.strictObject({
  source: nonBlankSchema,
  url: z.string().optional(),
  externalId: z.string().optional(),
  title: nonBlankSchema,
  body: z.string(),
  labels: z.array(z.string()).optional(),
});
export type Ticket = z.infer<typeof ticketSchema>;

/** `input` of a `core/review` task: the pull request to review. */
export const reviewInputSchema = z.strictObject({
  pr: z.strictObject({
    number: positiveIntSchema,
    url: z.string(),
    title: z.string(),
    author: z.string(),
    headRef: z.string(),
    baseRef: z.string(),
  }),
});
export type ReviewInput = z.infer<typeof reviewInputSchema>;

/** `input` of a `core/maintain` task: the dependency update pull request. */
export const maintainInputSchema = z.strictObject({
  pr: z.strictObject({
    number: positiveIntSchema,
    url: z.string(),
    headRef: z.string(),
    author: z.string(),
  }),
  update: z.strictObject({
    ecosystem: z.string(),
    package: nonBlankSchema,
    from: z.string(),
    to: z.string(),
    semver: semverBumpSchema,
  }),
});
export type MaintainInput = z.infer<typeof maintainInputSchema>;

/** `input` of a `core/improve` task: the correction class to enforce. */
export const improveInputSchema = z.strictObject({ class: slugSchema });
export type ImproveInput = z.infer<typeof improveInputSchema>;

/**
 * Process-specific input as stored. The handlers check it against the schema of the task's
 * process (`INPUT_SCHEMAS`); a plugin process takes any JSON object.
 */
export const taskInputSchema = jsonObjectSchema;
export type TaskInput = z.infer<typeof taskInputSchema>;
export const INPUT_SCHEMAS: Readonly<Record<string, z.ZodType>> = {
  // Validate this preference while keeping the original, open-ended project context.
  "core/build": z.object({ manualStart: z.boolean().optional() }),
  "core/review": reviewInputSchema,
  "core/maintain": maintainInputSchema,
  "core/improve": improveInputSchema,
};

/**
 * The CI steps of a pull request, each with the state of `ci` and, when there is one, the page
 * of its run; names are unique.
 */
export const prChecksSchema = z
  .array(z.strictObject({ name: nonBlankSchema, state: ciStateSchema, url: z.string().optional() }))
  .refine(
    (checks) => new Set(checks.map((check) => check.name)).size === checks.length,
    "names must be unique",
  );
export type PrCheck = z.infer<typeof prChecksSchema>[number];

/** What `pr.set` may report besides number, url and state; a field left out keeps its value. */
export const prFactsSchema = {
  ci: ciStateSchema.optional(),
  comments: nonNegativeIntSchema.optional(),
  /** The CI steps behind `ci`. */
  checks: prChecksSchema.optional(),
  /** The pull request has merge conflicts with its base. */
  conflicts: z.boolean().optional(),
  /** Commits its base is ahead of it: above 0 the pull request is stale. */
  behind: nonNegativeIntSchema.optional(),
  /**
   * The code host reported it open, not a draft and mergeable without a known block, with
   * complete CI steps, conflicts and staleness. It holds only for the facts it was reported
   * with: a report that brings new CI steps, conflicts or staleness without it drops it.
   */
  mergeable: z.boolean().optional(),
};

/** The pull request a task reports through `pr.set` (`tasks.pr_json`). */
export const taskPrSchema = z.strictObject({
  number: positiveIntSchema,
  url: z.string(),
  state: prStateSchema,
  ...prFactsSchema,
});
export type TaskPr = z.infer<typeof taskPrSchema>;

/**
 * The agent working a task (`tasks.agent_json`). `herdrWorkspace` and `herdrPane` are herdr's
 * workspace and pane ids; with herdr-app the space id and the terminal address (`t7`).
 */
export const taskAgentSchema = z.strictObject({
  label: z.string(),
  harness: z.string(),
  /** The live runtime run, distinct from the task session. */
  runId: z.string().optional(),
  /** Presentation of the current or last managed agent. Only runId indicates a live run. */
  run: z
    .strictObject({
      runtime: agentRuntimeIdSchema,
      role: sessionRoleSchema,
      approval: z.boolean(),
      /** Transitions the terminal's coarser `working` state cannot express. */
      phase: z.enum(["starting", "pausing"]).optional(),
      /** When the current activity began, not the last poll or the start of the process. */
      since: timestampSchema.optional(),
    })
    .optional(),
  herdrName: z.string().optional(),
  herdrWorkspace: z.string().optional(),
  herdrPane: z.string().optional(),
  state: agentStateSchema.optional(),
});
export type TaskAgent = z.infer<typeof taskAgentSchema>;

/** An agent as a caller names it in `task.start` and `task.continue`. */
export const agentRefSchema = z.strictObject({ label: nonBlankSchema, harness: nonBlankSchema });
export type AgentRef = z.infer<typeof agentRefSchema>;

/**
 * A row of `tasks` as every surface returns it: the column names of the table, with the JSON
 * columns parsed and named without their `_json` suffix (`ticket`, `input`, `pr`, `agent`).
 */
export const taskSchema = z.strictObject({
  id: taskIdSchema,
  project_id: projectIdSchema,
  kind: kindSchema,
  process_id: pluginRefSchema,
  stage: slugSchema,
  status: taskStatusSchema,
  /** A manual move left this active task in place without starting its automation. */
  automation_held: z.boolean().optional(),
  title: nonBlankSchema,
  priority: z.int(),
  ticket: ticketSchema.nullable(),
  input: taskInputSchema.nullable(),
  spec_md: z.string().nullable(),
  spec_frozen_hash: z.string().nullable(),
  spec_frozen_at: timestampSchema.nullable(),
  worktree_path: z.string().nullable(),
  branch: z.string().nullable(),
  base_ref: z.string().nullable(),
  pr: taskPrSchema.nullable(),
  agent: taskAgentSchema.nullable(),
  fix_rounds: nonNegativeIntSchema,
  red_rounds: nonNegativeIntSchema,
  last_red_hash: z.string().nullable(),
  needs_human_reason: z.string().nullable(),
  parent_task_id: taskIdSchema.nullable(),
  created_at: timestampSchema,
  updated_at: timestampSchema,
  started_at: timestampSchema.nullable(),
  finished_at: timestampSchema.nullable(),
});
export type Task = z.infer<typeof taskSchema>;

/** A row of `task.list`: the task without its spec Markdown and without the ticket's body. */
export const taskSummarySchema = taskSchema.omit({ spec_md: true, ticket: true }).extend({
  ticket: ticketSchema.omit({ body: true }).nullable(),
  /** Effective process, including project patches. A first human stage can launch its next role. */
  stageDriver: stageDriverSchema.nullable().optional(),
  stageTitle: z.string().optional(),
  agentRole: sessionRoleSchema.nullable().optional(),
  /** Runtime selected for the next launch of this role, not the last run. Null means manual. */
  agentRuntime: agentRuntimeIdSchema.nullable().optional(),
});
export type TaskSummary = z.infer<typeof taskSummarySchema>;

export const DEFAULT_PRIORITY = 2;
