import { z } from "zod";
import { verdictSchema } from "../enums.ts";
import { findingIdSchema, resolutionSchema, taskIdSchema } from "../ids.ts";
import {
  findingInputSchema,
  findingSchema,
  reviewSchema,
  reviewViewSchema,
  verdictProblems,
} from "../schemas/review.ts";
import { commandGroup, defineCommand } from "./define.ts";

const taskId = taskIdSchema.describe("The task id, for example B-14.");
const findingId = findingIdSchema.describe("The finding id, R<round>-F<n>, for example R1-F2.");

export const reviewCommands = commandGroup(
  defineCommand({
    name: "review.submit",
    description:
      "Submit a review round from a reviewer session. changes-requested needs at least one finding; approve must not carry a blocker or major.",
    input: z
      .strictObject({
        id: taskId,
        sessionId: z
          .string()
          .min(1)
          .describe(
            "brief.sessionId of the reviewer session task.start (role reviewer) opened in this stage.",
          ),
        verdict: verdictSchema.describe("approve or changes-requested."),
        findings: z
          .array(findingInputSchema)
          .describe("One per defect: severity, file, line (or null) and a one-sentence summary."),
      })
      .superRefine((review, ctx) => {
        for (const problem of verdictProblems(review.verdict, review.findings)) {
          ctx.addIssue({ code: "custom", ...problem });
        }
      }),
    output: reviewSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "review.resolve",
    description: 'Answer a finding with "fixed", "ticket:<ref>" or "wontfix: <reason>".',
    input: z.strictObject({
      id: taskId,
      finding: findingId,
      resolution: resolutionSchema.describe(
        'fixed, ticket:<ref> when it becomes separate work, or "wontfix: <reason>".',
      ),
    }),
    output: findingSchema,
    mcp: true,
    positional: ["id", "finding"],
  }),
  defineCommand({
    name: "review.get",
    description: "Get every review round of a task, newest first.",
    input: z.strictObject({ id: taskId }),
    output: reviewViewSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "review.select",
    description: "Choose which findings of a pull request review are posted.",
    input: z.strictObject({
      id: taskId,
      findings: z
        .array(
          z.strictObject({
            id: findingId,
            post: z.boolean().describe("Whether the finding is posted to the pull request."),
          }),
        )
        .describe("The findings to mark, each with its choice."),
    }),
    output: reviewViewSchema,
    mcp: false,
    human: true,
    positional: ["id"],
  }),
);
