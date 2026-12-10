import { z } from "zod";
import { taskIdSchema } from "../ids.ts";
import { nonBlankSchema, nonNegativeIntSchema } from "../schemas/common.ts";
import { commandGroup, defineCommand } from "./define.ts";

/** A changed file of a task's worktree against its merge base. */
export const diffFileEntrySchema = z.strictObject({
  path: z.string(),
  /** git's status letter: `A`, `M`, `D`, `R`, `C`, `T`, or `?` for an untracked file. */
  status: z.string(),
  added: nonNegativeIntSchema,
  removed: nonNegativeIntSchema,
  binary: z.boolean(),
});
export type DiffFileEntry = z.infer<typeof diffFileEntrySchema>;

/** The UI shows this many lines of a file diff before `Show whole diff`. */
export const DIFF_PREVIEW_LINES = 2000;

export const diffCommands = commandGroup(
  defineCommand({
    name: "diff.files",
    description: "List the files a task changed against its merge base, with line counts.",
    input: z.strictObject({
      id: taskIdSchema.describe("The task id, like B-14"),
    }),
    output: z.strictObject({
      /** false when the task has no worktree on disk (never created, or removed). */
      worktree: z.boolean(),
      /** true when the task had a worktree that is gone (removed after it finished or was cancelled). */
      removed: z.boolean().optional(),
      mergeBase: z.string().nullable(),
      changeKey: z.string().nullable(),
      files: z.array(diffFileEntrySchema),
    }),
    mcp: false,
    positional: ["id"],
  }),
  defineCommand({
    name: "diff.file",
    description: "Get the unified diff of one changed file of a task.",
    input: z.strictObject({
      id: taskIdSchema.describe("The task id, like B-14"),
      path: nonBlankSchema.describe(
        "Repository-relative path of a changed file, as diff files lists it",
      ),
    }),
    output: z.strictObject({
      path: z.string(),
      /** The whole unified diff text; the UI shows the first 2000 lines. */
      diff: z.string(),
      lines: nonNegativeIntSchema,
    }),
    mcp: false,
    positional: ["id", "path"],
  }),
);
