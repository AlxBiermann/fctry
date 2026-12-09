import { z } from "zod";
import { pluginAddScopeSchema, scaffoldPartSchema } from "../enums.ts";
import { pluginIdSchema, projectIdSchema, slugSchema, taskIdSchema } from "../ids.ts";
import { nonBlankSchema } from "../schemas/common.ts";
import {
  pluginActionResultSchema,
  pluginDetailSchema,
  pluginSummarySchema,
  pluginValidationSchema,
} from "../schemas/plugin.ts";
import { commandGroup, defineCommand } from "./define.ts";

const byId = z.strictObject({ id: pluginIdSchema });

export const pluginCommands = commandGroup(
  defineCommand({
    name: "plugin.list",
    description: "List the plugins with scope, version and state.",
    input: z.strictObject({}),
    output: z.array(pluginSummarySchema),
    mcp: true,
  }),
  defineCommand({
    name: "plugin.get",
    description: "Get a plugin with its manifest and its files with sizes and sha256.",
    input: byId,
    output: pluginDetailSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "plugin.add",
    description: "Register a plugin directory, globally or for one project. It starts disabled.",
    input: z.strictObject({
      path: nonBlankSchema,
      scope: pluginAddScopeSchema.optional(),
      project: projectIdSchema.optional(),
    }),
    output: pluginSummarySchema,
    mcp: true,
    positional: ["path"],
  }),
  defineCommand({
    name: "plugin.scaffold",
    description:
      "Write a working plugin skeleton (manifest and one skill, plus a process, server.mjs or ui.mjs per with).",
    input: z.strictObject({
      id: pluginIdSchema,
      scope: pluginAddScopeSchema.optional(),
      project: projectIdSchema.optional(),
      with: z.array(scaffoldPartSchema).optional(),
    }),
    output: z.strictObject({ id: pluginIdSchema, path: z.string(), files: z.array(z.string()) }),
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "plugin.validate",
    description: "Check a plugin directory: manifest, files, skills, processes, prefixes and tags.",
    input: z.strictObject({ path: nonBlankSchema }),
    output: pluginValidationSchema,
    text: (validation) =>
      validation.ok
        ? "ok"
        : validation.problems.map((problem) => `${problem.path}: ${problem.message}`).join("\n"),
    mcp: true,
    positional: ["path"],
  }),
  defineCommand({
    name: "plugin.enable",
    description:
      "Enable a plugin. A plugin that runs code in the daemon or changes a process needs a human's approval first.",
    input: byId,
    output: pluginSummarySchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "plugin.disable",
    description: "Disable a plugin and drop its registrations.",
    input: byId,
    output: pluginSummarySchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "plugin.reload",
    description:
      "Drop a plugin's registrations and load it again. Without id, rescan every plugin location (project plugins included) and reload all.",
    input: z.strictObject({ id: pluginIdSchema.optional() }),
    output: z.array(pluginSummarySchema),
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "plugin.remove",
    description: "Unregister a plugin. The built-in core plugin cannot be removed.",
    input: byId,
    output: z.strictObject({ id: pluginIdSchema, removed: z.literal(true) }),
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "plugin.action",
    description: "Run a plugin action on a task. Actions run only for a human caller.",
    input: z.strictObject({
      plugin: pluginIdSchema,
      action: slugSchema,
      task: taskIdSchema.optional(),
    }),
    output: pluginActionResultSchema,
    mcp: true,
    human: true,
    positional: ["plugin", "action", "task"],
  }),
  defineCommand({
    name: "plugin.approve",
    description:
      "Approve a plugin that runs code in the daemon or changes a process, and enable it.",
    input: byId,
    output: pluginSummarySchema,
    mcp: false,
    human: true,
    positional: ["id"],
  }),
);
