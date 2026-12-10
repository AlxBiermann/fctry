import { z } from "zod";
import { sessionRoleSchema, severitySchema, taskStatusSchema } from "../enums.ts";
import { stageHintsSchema } from "./agents.ts";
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
  handover: handoverSchema.nullable(),
  feedback: z.array(briefFeedbackSchema),
  /** Instructions of enabled plugins for the agent, in registration order. */
  notes: z.array(z.strictObject({ plugin: z.string(), text: z.string() })),
  gate: z
    .strictObject({ green: z.boolean(), failed: z.array(z.string()), report: z.string() })
    .nullable(),
  /** One sentence: what to do now. */
  next: z.string(),
});
export type Brief = z.infer<typeof briefSchema>;
