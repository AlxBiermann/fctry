import { z } from "zod";
import { ciStateSchema, prStateSchema } from "../enums.ts";
import { taskIdSchema } from "../ids.ts";
import { nonBlankSchema, nonNegativeIntSchema, positiveIntSchema } from "../schemas/common.ts";
import { taskSchema } from "../schemas/task.ts";
import { commandGroup, defineCommand } from "./define.ts";

export const prCommands = commandGroup(
  defineCommand({
    name: "pr.set",
    description:
      "Report a task's pull request: number, url, state and optionally CI state and open comment count. State merged finishes the task when its process allows.",
    input: z.strictObject({
      id: taskIdSchema,
      number: positiveIntSchema,
      url: nonBlankSchema,
      state: prStateSchema,
      ci: ciStateSchema.optional(),
      comments: nonNegativeIntSchema.optional(),
    }),
    output: taskSchema,
    mcp: true,
    positional: ["id"],
  }),
);
