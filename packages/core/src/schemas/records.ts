import { z } from "zod";
import { decisionKindSchema } from "../enums.ts";
import { nonBlankSchema, positiveIntSchema, timestampSchema } from "./common.ts";

/**
 * A row of `decisions` records a question or decision on a task. A resolved one has its `answer`; an
 * open question (`decision.ask`) has `answer: null` and its `recommended` answer until a human
 * answers it with `decision.answer`.
 */
export const decisionSchema = z.strictObject({
  id: z.string(),
  taskId: z.string(),
  kind: decisionKindSchema,
  question: z.string().nullable(),
  answer: nonBlankSchema.nullable(),
  /** The answer the asking agent recommends; null when it gave none. */
  recommended: z.string().nullable(),
  /** The ADR path for `adr`, else an optional reference. */
  ref: z.string().nullable(),
  createdAt: timestampSchema,
  /** When the answer was given: the creation time for a recorded decision, null while open. */
  answeredAt: timestampSchema.nullable(),
});
export type Decision = z.infer<typeof decisionSchema>;

/** Feedback as a caller adds it: a PR comment, a CI note, a human's retry note. */
export const feedbackInputSchema = z.strictObject({
  source: nonBlankSchema,
  body: nonBlankSchema,
  file: z.string().optional(),
  line: positiveIntSchema.optional(),
});
export type FeedbackInput = z.infer<typeof feedbackInputSchema>;

/** A row of `feedback`. */
export const feedbackSchema = z.strictObject({
  id: z.string(),
  taskId: z.string(),
  source: z.string(),
  body: z.string(),
  file: z.string().nullable(),
  line: positiveIntSchema.nullable(),
  createdAt: timestampSchema,
  resolvedAt: timestampSchema.nullable(),
});
export type Feedback = z.infer<typeof feedbackSchema>;

/** A correction class: kebab-case; `unclassified` and `dismissed` have fixed meanings. */
export const correctionClassSchema = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "expected a kebab-case class");

/** A row of `corrections`: one mistake a human or a reviewer corrected. */
export const correctionSchema = z.strictObject({
  id: z.string(),
  date: timestampSchema,
  projectId: z.string().nullable(),
  taskId: z.string().nullable(),
  class: correctionClassSchema,
  /** `task:<id>/review:<round>/<findingId>`, `task:<id>/escalation`, `task:<id>/human`, or free text. */
  source: z.string(),
  note: z.string(),
  /** The enforcer that now holds this class; null while there is none. */
  rule: z.string().nullable(),
});
export type Correction = z.infer<typeof correctionSchema>;

/** A class with its occurrences (`correction.report`, the Corrections page). */
export const correctionClassSummarySchema = z.strictObject({
  class: correctionClassSchema,
  occurrences: z.int().nonnegative(),
  /** Distinct tasks with a correction of this class. */
  tasks: z.int().nonnegative(),
  rule: z.string().nullable(),
  /** The open or latest `core/improve` task of this class. */
  improveTaskId: z.string().nullable(),
});
export type CorrectionClassSummary = z.infer<typeof correctionClassSummarySchema>;

/** `correction.report`: `due` lists classes with at least two distinct tasks and no rule. */
export const correctionReportSchema = z.strictObject({
  due: z.array(correctionClassSummarySchema),
  classes: z.array(correctionClassSummarySchema),
});
export type CorrectionReport = z.infer<typeof correctionReportSchema>;

/** A row of `errors`. */
export const errorRecordSchema = z.strictObject({
  id: z.string(),
  ts: timestampSchema,
  projectId: z.string().nullable(),
  taskId: z.string().nullable(),
  /** `agent`, `plugin:<id>`, `herdr`, `gate`, ... */
  source: z.string(),
  message: z.string(),
  detail: z.string().nullable(),
  resolvedAt: timestampSchema.nullable(),
});
export type ErrorRecord = z.infer<typeof errorRecordSchema>;
