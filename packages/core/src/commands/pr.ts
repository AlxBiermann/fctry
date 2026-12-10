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
      id: taskIdSchema.describe("The task id, like B-14"),
      number: positiveIntSchema.describe("The pull request number on the code host"),
      url: nonBlankSchema.describe("The pull request's web URL"),
      state: prStateSchema.describe("open, merged or closed"),
      ci: prFactsSchema.ci.describe("The combined CI state of the pull request's head"),
      comments: prFactsSchema.comments.describe("Count of review comments still open"),
      checks: prFactsSchema.checks.describe(
        "The CI steps behind ci, each a JSON object with name, state and optionally url",
      ),
      conflicts: prFactsSchema.conflicts.describe("true when it has merge conflicts with its base"),
      behind: prFactsSchema.behind.describe("Commits its base branch is ahead of it"),
    }),
    output: taskSchema,
    mcp: true,
    positional: ["id"],
  }),
);
