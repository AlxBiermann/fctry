import { z } from "zod";
import { prStateSchema } from "../enums.ts";
import { taskIdSchema } from "../ids.ts";
import { nonBlankSchema, positiveIntSchema } from "../schemas/common.ts";
import { prFactsSchema, taskSchema } from "../schemas/task.ts";
import { commandGroup, defineCommand } from "./define.ts";

export const prCommands = commandGroup(
  defineCommand({
    name: "pr.set",
    description:
      "Report a task's pull request: number, url, state and optionally the CI state, the CI steps (checks), merge conflicts, the commits it is behind its base and the open comment count. A field left out keeps its value. State merged finishes the task when its process allows.",
    input: z.strictObject({
      id: taskIdSchema,
      number: positiveIntSchema,
      url: nonBlankSchema,
      state: prStateSchema,
      ...prFactsSchema,
    }),
    output: taskSchema,
    mcp: true,
    positional: ["id"],
  }),
);
