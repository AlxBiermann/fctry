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
      project: projectIdSchema.optional(),
      task: taskIdSchema.optional(),
      class: correctionClassSchema.optional(),
      source: nonBlankSchema,
      note: nonBlankSchema,
    }),
    output: correctionSchema,
    mcp: true,
  }),
  defineCommand({
    name: "correction.list",
    description: "List corrections, filtered by project or class.",
    input: z.strictObject({
      project: projectIdSchema.optional(),
      class: correctionClassSchema.optional(),
    }),
    output: z.array(correctionSchema),
    mcp: true,
  }),
  defineCommand({
    name: "correction.classify",
    description: "Give a correction its class (kebab-case; dismissed drops it).",
    input: z.strictObject({ id: nonBlankSchema, class: correctionClassSchema }),
    output: correctionSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "correction.report",
    description:
      "List the correction classes; due holds those with at least two distinct tasks and no rule.",
    input: z.strictObject({ project: projectIdSchema.optional() }),
    output: correctionReportSchema,
    mcp: true,
  }),
  defineCommand({
    name: "correction.rule",
    description: "Record the enforcer that now holds a correction class.",
    input: z.strictObject({ class: correctionClassSchema, rule: nonBlankSchema }),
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
      task: taskIdSchema.optional(),
      message: nonBlankSchema,
      detail: z.string().optional(),
    }),
    output: errorRecordSchema,
    mcp: true,
  }),
  defineCommand({
    name: "error.list",
    description: "List errors, open ones by default.",
    input: z.strictObject({
      project: projectIdSchema.optional(),
      resolved: z.boolean().optional(),
    }),
    output: z.array(errorRecordSchema),
    mcp: false,
  }),
  defineCommand({
    name: "error.resolve",
    description: "Mark an error as resolved.",
    input: z.strictObject({ id: nonBlankSchema }),
    output: errorRecordSchema,
    mcp: false,
    positional: ["id"],
  }),
);
