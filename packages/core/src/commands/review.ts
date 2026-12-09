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

export const reviewCommands = commandGroup(
  defineCommand({
    name: "review.submit",
    description:
      "Submit a review round from a reviewer session. changes-requested needs at least one finding; approve must not carry a blocker or major.",
    input: z
      .strictObject({
        id: taskIdSchema,
        sessionId: z.string().min(1),
        verdict: verdictSchema,
        findings: z.array(findingInputSchema),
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
      id: taskIdSchema,
      finding: findingIdSchema,
      resolution: resolutionSchema,
    }),
    output: findingSchema,
    mcp: true,
    positional: ["id", "finding"],
  }),
  defineCommand({
    name: "review.get",
    description: "Get every review round of a task, newest first.",
    input: z.strictObject({ id: taskIdSchema }),
    output: reviewViewSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "review.select",
    description: "Choose which findings of a pull request review are posted.",
    input: z.strictObject({
      id: taskIdSchema,
      findings: z.array(z.strictObject({ id: findingIdSchema, post: z.boolean() })),
    }),
    output: reviewViewSchema,
    mcp: false,
    human: true,
    positional: ["id"],
  }),
);
