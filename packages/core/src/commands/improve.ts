import { z } from "zod";
import { projectIdSchema, taskIdSchema } from "../ids.ts";
import { nonBlankSchema } from "../schemas/common.ts";
import {
  correctionClassSchema,
  correctionReportSchema,
  correctionSchema,
  errorRecordSchema,
} from "../schemas/records.ts";
import { commandGroup, defineCommand } from "./define.ts";

export const improveCommands = commandGroup(
  defineCommand({
    name: "correction.add",
    description: "Record a corrected mistake; without class it is unclassified.",
    input: z.strictObject({
      project: projectIdSchema.optional().describe("The project id the mistake happened in"),
      task: taskIdSchema.optional().describe("The task id the mistake happened on, like B-14"),
      class: correctionClassSchema
        .optional()
        .describe("A kebab-case class like missing-test; leave out to classify later"),
      source: nonBlankSchema.describe("Who corrected it, like review, human or gate"),
      note: nonBlankSchema.describe("One or two sentences on the mistake and its correction"),
    }),
    output: correctionSchema,
    mcp: true,
  }),
  defineCommand({
    name: "correction.list",
    description: "List corrections, filtered by project or class.",
    input: z.strictObject({
      project: projectIdSchema
        .optional()
        .describe("A project id to filter by; all projects without it"),
      class: correctionClassSchema.optional().describe("A kebab-case class to filter by"),
    }),
    output: z.array(correctionSchema),
    mcp: true,
  }),
  defineCommand({
    name: "correction.classify",
    description: "Give a correction its class (kebab-case; dismissed drops it).",
    input: z.strictObject({
      id: nonBlankSchema.describe("The correction id from correction_list"),
      class: correctionClassSchema.describe(
        "A kebab-case class like missing-test, or dismissed to drop it",
      ),
    }),
    output: correctionSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "correction.report",
    description:
      "List the correction classes; due holds those with at least two distinct tasks and no rule.",
    input: z.strictObject({
      project: projectIdSchema
        .optional()
        .describe("A project id to filter by; all projects without it"),
    }),
    output: correctionReportSchema,
    mcp: true,
  }),
  defineCommand({
    name: "correction.rule",
    description: "Record the enforcer that now holds a correction class.",
    input: z.strictObject({
      class: correctionClassSchema.describe(
        "The kebab-case correction class from correction_report",
      ),
      rule: nonBlankSchema.describe(
        "What now enforces it: a lint rule, test, gate check or skill line, by name or path",
      ),
    }),
    output: z.strictObject({
      class: z.string(),
      rule: z.string(),
      corrections: z.int().nonnegative(),
    }),
    mcp: true,
    positional: ["class"],
  }),
  defineCommand({
    name: "error.report",
    description: "Report an error that stopped work, optionally on a task.",
    input: z.strictObject({
      task: taskIdSchema.optional().describe("The task id the error stopped, like B-14"),
      message: nonBlankSchema.describe("One line on what failed"),
      detail: z.string().optional().describe("Longer detail, like the command output or a stack"),
    }),
    output: errorRecordSchema,
    mcp: true,
  }),
  defineCommand({
    name: "error.list",
    description: "List errors, open ones by default.",
    input: z.strictObject({
      project: projectIdSchema
        .optional()
        .describe("A project id to filter by; all projects without it"),
      resolved: z.boolean().optional().describe("true lists resolved errors instead of open ones"),
    }),
    output: z.array(errorRecordSchema),
    mcp: false,
  }),
  defineCommand({
    name: "error.resolve",
    description: "Mark an error as resolved.",
    input: z.strictObject({ id: nonBlankSchema.describe("The error id from error list") }),
    output: errorRecordSchema,
    mcp: false,
    positional: ["id"],
  }),
);
