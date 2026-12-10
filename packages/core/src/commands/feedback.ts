import { z } from "zod";
import { taskIdSchema } from "../ids.ts";
import { nonBlankSchema } from "../schemas/common.ts";
import { feedbackInputSchema, feedbackSchema } from "../schemas/records.ts";
import { commandGroup, defineCommand } from "./define.ts";

export const feedbackCommands = commandGroup(
  defineCommand({
    name: "feedback.add",
    description:
      "Bring feedback in (PR review comments, CI notes). On a task in its PR stage this sends it back to building and restarts its rounds.",
    input: z.strictObject({
      id: taskIdSchema.describe("The task id, like B-14"),
      items: z
        .array(feedbackInputSchema)
        .min(1, "must hold at least one item")
        .describe(
          "The feedback items, each a JSON object with source (like github) and body, optionally file and line",
        ),
    }),
    output: z.array(feedbackSchema),
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "feedback.resolve",
    description: "Mark one feedback item of a task as addressed.",
    input: z.strictObject({
      id: taskIdSchema.describe("The task id, like B-14"),
      feedback: nonBlankSchema.describe("Id of the feedback item from feedback_add or task_get"),
    }),
    output: feedbackSchema,
    mcp: true,
    positional: ["id", "feedback"],
  }),
);
