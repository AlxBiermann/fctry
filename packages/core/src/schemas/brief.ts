import { z } from "zod";
import { sessionRoleSchema, severitySchema, taskStatusSchema } from "../enums.ts";
import { agentGuidanceSchema, stageHintsSchema } from "./agents.ts";
import { positiveIntSchema } from "./common.ts";
import { handoverSchema } from "./session.ts";
import { proofCriterionSchema } from "./spec.ts";
import { taskInputSchema, taskPrSchema, ticketSchema } from "./task.ts";

/** Something the agent must answer before new work: open feedback or an unresolved finding. */
export const briefFeedbackSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("feedback"),
    id: z.string(),
    source: z.string(),
    body: z.string(),
    file: z.string().nullable(),
    line: positiveIntSchema.nullable(),
  }),
  z.strictObject({
    type: z.literal("finding"),
    id: z.string(),
    round: positiveIntSchema,
    severity: severitySchema,
    file: z.string(),
    line: positiveIntSchema.nullable(),
    summary: z.string(),
  }),
]);
export type BriefFeedback = z.infer<typeof briefFeedbackSchema>;

/** What `task.start` and `task.continue` return to an agent. */
export const briefSchema = z.strictObject({
  task: z.strictObject({
    id: z.string(),
    kind: z.string(),
    /** `<pluginId>/<id>`. */
    process: z.string(),
    stage: z.string(),
    status: taskStatusSchema,
    title: z.string(),
    fixRound: z.int().nonnegative(),
    redRound: z.int().nonnegative(),
    project: z.strictObject({ id: z.string(), repoPath: z.string(), defaultBranch: z.string() }),
    worktree: z
      .strictObject({
        path: z.string(),
        branch: z.string().nullable(),
        baseRef: z.string().nullable(),
      })
      .nullable(),
    ticket: ticketSchema.nullable(),
    /** The spec Markdown; null when the task has none. */
    spec: z.string().nullable(),
    criteria: z.array(proofCriterionSchema),
    pr: taskPrSchema.nullable(),
    input: taskInputSchema.nullable(),
  }),
  role: sessionRoleSchema,
  sessionId: z.string(),
  /** The current stage's skill, `{uri: "skill://core/build/SKILL.md", name: "build"}`. */
  skill: z.strictObject({ uri: z.string(), name: z.string() }).nullable(),
  /**
   * The model and effort this stage asks for, keyed by harness program (`claude`, `codex`): an
   * agent that can start a subagent on them works the stage there. Null when none is set.
   */
  run: stageHintsSchema.nullable(),
  /** Working preferences for this process. They grant no additional permissions. */
  guidance: agentGuidanceSchema.optional(),
  handover: handoverSchema.nullable(),
  feedback: z.array(briefFeedbackSchema),
  /** Instructions of enabled plugins for the agent, in registration order. */
  notes: z.array(z.strictObject({ plugin: z.string(), text: z.string() })),
  gate: z
    .strictObject({ green: z.boolean(), failed: z.array(z.string()), report: z.string() })
    .nullable(),
  /**
   * The project's effective gate checks, in order: run them yourself
   * before handing to the gate. `files` are the globs a check is limited to; null runs it always.
   * Empty when the project has no valid gate configuration.
   */
  checks: z.array(
    z.strictObject({ id: z.string(), run: z.string(), files: z.array(z.string()).nullable() }),
  ),
  /**
   * The rounds of the task's process. `redRoundsLeft`: red gate runs until a human is asked (the
   * last one asks); `fixRoundsLeft`: `changes-requested` reviews that still send the task back
   * for a fix round before a human is asked.
   */
  limits: z.strictObject({
    maxRedRounds: z.int().nonnegative(),
    maxFixRounds: z.int().nonnegative(),
    redRoundsLeft: z.int().nonnegative(),
    fixRoundsLeft: z.int().nonnegative(),
  }),
  /** One sentence: what to do now. */
  next: z.string(),
});
export type Brief = z.infer<typeof briefSchema>;
