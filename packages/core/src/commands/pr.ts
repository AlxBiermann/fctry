import { z } from "zod";
import { prStateSchema } from "../enums.ts";
import { taskIdSchema } from "../ids.ts";
import { nonBlankSchema, positiveIntSchema } from "../schemas/common.ts";
import { prFactsSchema, taskPrSchema, taskSchema } from "../schemas/task.ts";
import { commandGroup, defineCommand } from "./define.ts";

export const prCommands = commandGroup(
  defineCommand({
    name: "pr.set",
    description:
      "Report a task's pull request: number, url, state and optionally the CI state, the CI steps (checks), merge conflicts, the commits it is behind its base, whether it can be merged and the open comment count. A field left out keeps its value, except mergeable, which a report with new CI, checks, conflicts or behind drops. State merged finishes the task when its process allows.",
    input: z.strictObject({
      id: taskIdSchema.describe("The task id, like B-14"),
      number: positiveIntSchema.describe("The pull request number on the code host"),
      url: nonBlankSchema.describe("The pull request's web URL"),
      state: prStateSchema.describe("open, merged or closed"),
      ifPr: taskPrSchema
        .nullable()
        .optional()
        .describe(
          "Apply only to an unfinished task with exactly this previous PR (null for none). Otherwise return the current task unchanged.",
        ),
      ci: prFactsSchema.ci.describe("The combined CI state of the pull request's head"),
      comments: prFactsSchema.comments.describe("Count of review comments still open"),
      checks: prFactsSchema.checks.describe(
        "The CI steps behind ci, each a JSON object with name, state and optionally url",
      ),
      conflicts: prFactsSchema.conflicts.describe("true when it has merge conflicts with its base"),
      behind: prFactsSchema.behind.describe("Commits its base branch is ahead of it"),
      mergeable: prFactsSchema.mergeable.describe(
        "true only when the code host reports it open, not a draft and mergeable without a known block, and ci, checks, conflicts and behind are complete",
      ),
    }),
    output: taskSchema,
    mcp: true,
    positional: ["id"],
  }),
);
