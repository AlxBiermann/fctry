import { z } from "zod";
import {
  actionViaSchema,
  agentStateSchema,
  areaSchema,
  ciStateSchema,
  detailTabSchema,
  lampStateSchema,
  prStateSchema,
  semverBumpSchema,
  sessionRoleSchema,
  stageDriverSchema,
  taskStatusSchema,
} from "../enums.ts";
import { factoryEventSchema } from "../events.ts";
import { agentDestinationSchema } from "./agent-run.ts";
import { nonNegativeIntSchema, ratioSchema, timestampSchema } from "./common.ts";
import { gateRunSchema } from "./gate.ts";
import { processSchema } from "./process.ts";
import { projectSchema } from "./project.ts";
import { feedbackSchema } from "./records.ts";
import { handoverSchema, sessionSchema } from "./session.ts";
import { prChecksSchema, taskAgentSchema, taskSchema } from "./task.ts";

const countSchema = nonNegativeIntSchema;

/** A plugin action offered on a task in its current stage (`plugin.action`). */
export const availableActionSchema = z.strictObject({
  plugin: z.string(),
  id: z.string(),
  title: z.string(),
  via: actionViaSchema,
  confirm: z.boolean(),
  agent: agentDestinationSchema
    .extend({
      projectId: z.string(),
      providerName: z.string().optional(),
    })
    .optional(),
});
export type AvailableAction = z.infer<typeof availableActionSchema>;

/** One lamp of a compact strip or a lamp board. */
export const lampSchema = z.strictObject({ id: z.string(), state: lampStateSchema });
export type Lamp = z.infer<typeof lampSchema>;

/**
 * The latest gate of a task as cards show it. `green` is true only when the whole latest run is
 * green (every `ok` lamp then turns `--go`); `running` names the check that runs now.
 */
export const gateSummarySchema = z.strictObject({
  runId: z.string(),
  green: z.boolean().nullable(),
  failed: z.array(z.string()),
  running: z.string().nullable(),
  lamps: z.array(lampSchema),
  finishedAt: timestampSchema.nullable(),
});
export type GateSummary = z.infer<typeof gateSummarySchema>;

/** Why a row is under `Needs you`, in the order Home lists them. */
export const ATTENTION_SOURCES = ["needs_human", "blocked", "awaiting_human", "paused"] as const;
export const attentionSourceSchema = z.enum(ATTENTION_SOURCES);
export type AttentionSource = z.infer<typeof attentionSourceSchema>;

/**
 * A row of `Needs you`. `reason` is the sentence to show: the `needs_human_reason`,
 * `Agent is waiting for input`, `1 question waits for your answer`, `Spec is ready for your
 * approval`, `Findings are ready to triage`, `Ready to merge`, `CI fails on pull request #<n>`;
 * for `paused` it is the handover summary and the UI writes `Paused <age> ago: <summary>` from
 * `since`.
 */
export const attentionRowSchema = z.strictObject({
  source: attentionSourceSchema,
  taskId: z.string(),
  stage: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  area: areaSchema.nullable(),
  title: z.string(),
  reason: z.string(),
  since: timestampSchema,
  /** Only blocked rows point to a run. Others open the task, resume its agent or continue a stage. */
  runId: z.string().optional(),
  action: z.enum(["open", "answer", "resume", "continue"]),
});
export type AttentionRow = z.infer<typeof attentionRowSchema>;

/** Why a card's task is under `Needs you`: the same source and reason as its row. */
export const cardAttentionSchema = z.strictObject({
  source: attentionSourceSchema,
  reason: z.string(),
  /** The normal human merge step, not a pending question or another hold. */
  mergePrompt: z.literal(true).optional(),
});
export type CardAttention = z.infer<typeof cardAttentionSchema>;

/** Why a task is under `Needs you`, with the detail tab that shows the reason. */
export const taskAttentionSchema = cardAttentionSchema.extend({ tab: detailTabSchema });
export type TaskAttention = z.infer<typeof taskAttentionSchema>;

/** A task linked to another: a refine task and the build task its approval created. */
export const taskLinkSchema = z.strictObject({
  id: z.string(),
  title: z.string(),
  area: areaSchema.nullable(),
});
export type TaskLink = z.infer<typeof taskLinkSchema>;

/**
 * A task on a board. Fields a template does not need are null; each template reads only the
 * fields of its column (see the card anatomy table of the spec).
 */
export const cardSchema = z.strictObject({
  id: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  kind: z.string(),
  process: z.string(),
  stage: z.string(),
  /** The role this stage can launch, including the first human stage and project-only processes. */
  agentRole: sessionRoleSchema.optional(),
  /** The template or plugin card of the stage. */
  card: z.string(),
  status: taskStatusSchema,
  title: z.string(),
  priority: z.int(),
  createdAt: timestampSchema,
  startedAt: timestampSchema.nullable(),
  finishedAt: timestampSchema.nullable(),
  /** When the task entered its current stage (elapsed time on Building cards). */
  enteredStageAt: timestampSchema,
  /** `finished_at - started_at` in hours; null until finished. */
  leadTimeHours: z.number().nonnegative().nullable(),
  fixRound: countSchema,
  redRound: countSchema,
  maxFixRounds: countSchema,
  agent: z
    .strictObject({
      label: z.string(),
      harness: z.string(),
      state: agentStateSchema.nullable(),
      herdrName: z.string().nullable(),
      runId: z.string().optional(),
      run: taskAgentSchema.shape.run,
    })
    .nullable(),
  /** Active in an agent stage, no event for 30 minutes and no live runtime. */
  stale: z.boolean(),
  /**
   * In an agent stage: a live run or an independently opened session in the stage's role.
   * `agent` alone does not say so: it names the last agent, also after its session ended.
   */
  agentAttached: z.boolean(),
  /** Whether an external session can link to Activity in this task's effective process. */
  hasActivityTab: z.boolean(),
  paused: z.strictObject({ at: timestampSchema, summary: z.string(), by: z.string() }).nullable(),
  needsHumanReason: z.string().nullable(),
  ticket: z.strictObject({ source: z.string(), title: z.string(), body: z.string() }).nullable(),
  spec: z
    .strictObject({
      goal: z.string().nullable(),
      criteria: countSchema,
      scopeGlobs: countSchema,
      valid: z.boolean(),
      frozen: z.boolean(),
    })
    .nullable(),
  diff: z.strictObject({ added: countSchema, removed: countSchema, files: countSchema }).nullable(),
  gate: gateSummarySchema.nullable(),
  proofs: z.strictObject({ passing: countSchema, total: countSchema }),
  review: z
    .strictObject({
      /**
       * The review awaited or under way in this cycle: 1 + `changes-requested` reviews since the
       * last resolution, reopening or feedback, at most `maxRounds` (same as `reviewRound`).
       */
      round: countSchema,
      maxRounds: countSchema,
      counts: z.strictObject({
        blocker: countSchema,
        major: countSchema,
        minor: countSchema,
        nit: countSchema,
      }),
      answered: countSchema,
      total: countSchema,
    })
    .nullable(),
  pr: z
    .strictObject({
      number: z.int().positive(),
      url: z.string(),
      state: prStateSchema,
      ci: ciStateSchema,
      comments: countSchema.nullable(),
      /** The CI steps behind `ci`; empty when none were reported. */
      checks: prChecksSchema,
      conflicts: z.boolean(),
      /** Commits the base is ahead; above 0 the pull request is stale. */
      behind: countSchema,
      /**
       * True only for an open pull request reported mergeable together with explicit conflicts
       * (none), behind and ci; anything missing or older reads as false. `ci` and `behind` still
       * say whether CI passes and whether it is up to date.
       */
      mergeable: z.boolean().optional(),
    })
    .nullable(),
  /** Unresolved feedback (`2 comments to address`). */
  openFeedback: countSchema,
  decisions: z
    .strictObject({ decisions: countSchema, terms: countSchema, adrs: countSchema })
    .nullable(),
  /** The dependency update of a `core/maintain` task. */
  update: z
    .strictObject({
      /** Dependabot's package ecosystem (`npm`, `github_actions`); may be empty. */
      ecosystem: z.string().optional(),
      package: z.string(),
      from: z.string(),
      to: z.string(),
      semver: semverBumpSchema,
    })
    .nullable(),
  /** The pull request a `core/review` task reviews (`input.pr`); null for other processes. */
  reviewPr: z
    .strictObject({
      number: z.int().positive(),
      url: z.string(),
      title: z.string(),
      author: z.string(),
    })
    .nullable(),
  actions: z.array(availableActionSchema),
  /** Why the task is under `Needs you`; null when it is not. */
  attention: cardAttentionSchema.nullable(),
});
export type Card = z.infer<typeof cardSchema>;

export const boardColumnSchema = z.strictObject({
  stage: z.strictObject({
    id: z.string(),
    title: z.string(),
    card: z.string(),
    driver: stageDriverSchema.nullable(),
    terminal: z.boolean(),
  }),
  /** Every card of the stage; a terminal column is newest first and the UI shows the first 20. */
  cards: z.array(cardSchema),
});
export type BoardColumn = z.infer<typeof boardColumnSchema>;

/** `board.get`: one area for one process (the selected one of the area's processes). */
export const boardSchema = z.strictObject({
  area: areaSchema,
  projectId: z.string().nullable(),
  /** Processes of the area, for the segmented control when there are several. */
  processes: z.array(z.strictObject({ ref: z.string(), title: z.string() })),
  process: z.string(),
  /** The summary line: `2 need you  5 in flight  12 merged in 7 days`. */
  summary: z.strictObject({
    needsYou: countSchema,
    inFlight: countSchema,
    finishedLast7Days: countSchema,
  }),
  needsYou: z.array(attentionRowSchema),
  columns: z.array(boardColumnSchema),
  /** The plugin actions with `placement: ["board"]` for the shown process, run without a task. */
  actions: z.array(availableActionSchema),
});
export type Board = z.infer<typeof boardSchema>;

export const inFlightCellSchema = z.strictObject({
  /** Active tasks in agent or system stages. */
  inFlight: countSchema,
  /** Tasks in the first stage of their process. */
  waiting: countSchema,
});

/** `dashboard.get`: Home and the sidebar numbers. */
export const dashboardSchema = z.strictObject({
  projectId: z.string().nullable(),
  needsYou: z.array(attentionRowSchema),
  /** Per area, the count of its tasks that need the human (the sidebar number). */
  areaCounts: z.strictObject({
    review: countSchema,
    refine: countSchema,
    build: countSchema,
    maintain: countSchema,
  }),
  inFlight: z.array(
    z.strictObject({
      projectId: z.string(),
      projectName: z.string(),
      cells: z.strictObject({
        review: inFlightCellSchema,
        refine: inFlightCellSchema,
        build: inFlightCellSchema,
        maintain: inFlightCellSchema,
      }),
    }),
  ),
  lastDays: z.strictObject({
    days: z.int().positive(),
    /** Tasks that finished in a stage with id `merged` (build and maintain). */
    merged: countSchema,
    medianLeadTimeHours: z.number().nonnegative().nullable(),
    firstPassReviewRate: ratioSchema,
    escalated: countSchema,
  }),
  openErrors: countSchema,
});
export type Dashboard = z.infer<typeof dashboardSchema>;

/** `stats.get`. Every ratio and every figure with a denominator under 5 is null (`not measured`). */
export const statsSchema = z.strictObject({
  projectId: z.string().nullable(),
  days: z.int().positive(),
  finishedPerDay: z.array(z.strictObject({ date: z.string(), count: countSchema })),
  leadTime: z.array(
    z.strictObject({
      process: z.string(),
      /** The title of the effective process; absent when the process is gone. */
      processTitle: z.string().optional(),
      n: countSchema,
      p50Hours: z.number().nonnegative().nullable(),
      p90Hours: z.number().nonnegative().nullable(),
    }),
  ),
  stageTime: z.array(
    z.strictObject({
      process: z.string(),
      processTitle: z.string().optional(),
      stage: z.string(),
      /** The stage's title in the effective process; absent when the process is gone. */
      stageTitle: z.string().optional(),
      n: countSchema,
      medianHours: z.number().nonnegative().nullable(),
    }),
  ),
  firstPassReviewRate: ratioSchema,
  meanFixRounds: z.number().nonnegative().nullable(),
  escalationRate: ratioSchema,
  redRate: z.array(z.strictObject({ check: z.string(), runs: countSchema, rate: ratioSchema })),
  pausesPerFinishedTask: z.number().nonnegative().nullable(),
  medianPausedHours: z.number().nonnegative().nullable(),
  proofCoverage: ratioSchema,
});
export type Stats = z.infer<typeof statsSchema>;

/**
 * `task.get`: the task row plus what its detail page needs beyond the per-tab commands. The row's
 * keys keep the snake_case column names of `tasks` (the spec's CLI checks read `red_rounds`,
 * `fix_rounds`, `needs_human_reason`); every key added here is derived, not a column, and is
 * camelCase like the rest of the read models.
 */
export const taskDetailSchema = taskSchema.extend({
  /** The effective process (patches applied). */
  process: processSchema,
  project: projectSchema,
  area: areaSchema.nullable(),
  sessions: z.array(sessionSchema),
  /** Newest first. */
  handovers: z.array(handoverSchema),
  feedback: z.array(feedbackSchema),
  /** Show Decisions for this task, even when its process doesn't normally include the tab. */
  hasDecisions: z.literal(true).optional(),
  /** The newest events of the task (at most 30), newest first; `task.events` pages older ones. */
  events: z.array(factoryEventSchema),
  /** Every event of the task, counted. */
  eventCount: countSchema,
  /** The latest gate run; null when none ran. */
  gate: gateRunSchema.nullable(),
  /**
   * The review awaited or under way in this cycle: 1 + `changes-requested` reviews since the last
   * resolution, reopening or feedback, at most `maxFixRounds + 1` (`Review round <n> of <m>`).
   */
  reviewRound: countSchema,
  /** When the task entered its current stage. */
  enteredStageAt: timestampSchema,
  stale: z.boolean(),
  /** The same as on the task's card: an agent works the stage, so none is started beside it. */
  agentAttached: z.boolean(),
  /** The same sentence as `brief.next`. */
  next: z.string(),
  /**
   * What happens next, for a human (never tool names or skills): the Home sentences in human
   * stages, the agent's activity, session attachment or `No agent attached.`
   * in agent stages, `Waiting for the pull request to merge.` in a PR stage, `Gate running.` or
   * `Waiting for the gate.` in a system stage.
   */
  humanNext: z.string(),
  actions: z.array(availableActionSchema),
  /** The task this one was made from (a build task's refine task); null when none. */
  parent: taskLinkSchema.nullable(),
  /** The tasks made from this one (a refine task's build task). */
  children: z.array(taskLinkSchema),
  /** Why the task is under `Needs you` and the tab that shows it; null when it is not. */
  attention: taskAttentionSchema.nullable(),
});
export type TaskDetail = z.infer<typeof taskDetailSchema>;
