import { z } from "zod";
import { MUST_RESOLVE, severitySchema, verdictSchema } from "../enums.ts";
import { findingIdSchema, resolutionSchema } from "../ids.ts";
import { nonBlankSchema, positiveIntSchema, timestampSchema } from "./common.ts";

/** A finding as a reviewer submits it. */
export const findingInputSchema = z.strictObject({
  severity: severitySchema,
  file: nonBlankSchema,
  line: positiveIntSchema.nullable(),
  summary: nonBlankSchema,
});
export type FindingInput = z.infer<typeof findingInputSchema>;

/** A stored finding with its id `R<round>-F<n>`, its resolution and, for `core/review`, the post choice. */
export const findingSchema = findingInputSchema.extend({
  id: findingIdSchema,
  resolution: resolutionSchema.nullable(),
  post: z.boolean().nullable(),
});
export type Finding = z.infer<typeof findingSchema>;

/**
 * The verdict rules: `changes-requested` needs at least one finding, `approve` must not carry a
 * blocker or major finding.
 */
export function verdictProblems(
  verdict: z.infer<typeof verdictSchema>,
  findings: readonly FindingInput[],
): { path: (string | number)[]; message: string }[] {
  if (verdict === "changes-requested" && findings.length === 0) {
    return [{ path: ["findings"], message: "changes-requested needs at least one finding" }];
  }
  if (verdict === "approve") {
    return findings.flatMap((finding, index) =>
      MUST_RESOLVE.includes(finding.severity)
        ? [
            {
              path: ["findings", index, "severity"],
              message: `approve must not carry a ${finding.severity} finding`,
            },
          ]
        : [],
    );
  }
  return [];
}

/** A row of `reviews`: one round. */
export const reviewSchema = z.strictObject({
  id: z.string(),
  taskId: z.string(),
  round: positiveIntSchema,
  sessionId: z.string(),
  /** The reviewing agent's label. */
  reviewer: z.string(),
  verdict: verdictSchema,
  changeKey: z.string().nullable(),
  findings: z.array(findingSchema),
  createdAt: timestampSchema,
});
export type Review = z.infer<typeof reviewSchema>;

/** `review.get`: every round, newest first. */
export const reviewViewSchema = z.strictObject({
  taskId: z.string(),
  rounds: z.array(reviewSchema),
  /** `limits.maxFixRounds + 1`: the most review rounds before a human is asked. */
  maxRounds: positiveIntSchema,
});
export type ReviewView = z.infer<typeof reviewViewSchema>;
