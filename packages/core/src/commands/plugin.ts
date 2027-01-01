import { z } from "zod";
import { areaSchema, pluginAddScopeSchema, scaffoldPartSchema } from "../enums.ts";
import { signalNameSchema } from "../events.ts";
import {
  pluginIdSchema,
  pluginRefSchema,
  projectIdSchema,
  slugSchema,
  taskIdSchema,
} from "../ids.ts";
import { agentDestinationSchema } from "../schemas/agent-run.ts";
import { commandTextSchema, nonBlankSchema, nonNegativeIntSchema } from "../schemas/common.ts";
import {
  pluginActionResultSchema,
  pluginDetailSchema,
  pluginFileTextSchema,
  pluginJobSchema,
  pluginSettingValueSchema,
  pluginSettingsViewSchema,
  pluginSummarySchema,
  pluginValidationSchema,
} from "../schemas/plugin.ts";
import { commandGroup, defineCommand } from "./define.ts";

const pluginId = pluginIdSchema.describe(
  "The plugin id, like github, as plugin_list shows it (the name of its directory)",
);
const byId = z.strictObject({ id: pluginId });
const scope = pluginAddScopeSchema
  .optional()
  .describe("global (every project, the default) or project (one project only)");
const project = projectIdSchema
  .optional()
  .describe("The project id, like aletha, as project_list shows it; needed for scope project");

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
    description:
      "Get a plugin with its manifest, every file with size, sha256 and whether the approval covers it, its settings and its scheduled jobs.",
    input: byId,
    output: pluginDetailSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "plugin.add",
    description: "Register a plugin directory, globally or for one project. It starts disabled.",
    input: z.strictObject({
      path: nonBlankSchema.describe(
        "The plugin directory, absolute or relative to the caller's directory; it holds fctry-plugin.json",
      ),
      scope,
      project,
    }),
    output: pluginSummarySchema,
    mcp: true,
    positional: ["path"],
  }),
  defineCommand({
    name: "plugin.scaffold",
    description:
      "Write a working plugin skeleton with a skill and optional process, server, UI or agent runtime.",
    input: z.strictObject({
      id: pluginId,
      scope,
      project,
      with: z
        .array(scaffoldPartSchema)
        .optional()
        .describe(
          "Optional parts include process, server, ui and agent. Repeat --with to combine them.",
        ),
    }),
    output: z.strictObject({ id: pluginIdSchema, path: z.string(), files: z.array(z.string()) }),
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "plugin.validate",
    description:
      "Check a plugin directory: manifest, files, skills, settings, processes, prefixes, tags and the fctry version it needs.",
    input: z.strictObject({
      path: nonBlankSchema.describe(
        "The plugin directory, absolute or relative to the caller's directory",
      ),
    }),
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
      "Enable a plugin. A plugin that runs code or shell commands, or changes a process, needs a human's approval first.",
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
    input: z.strictObject({
      id: pluginIdSchema
        .optional()
        .describe("The plugin id, like github; without it every plugin is reloaded"),
    }),
    output: z.array(pluginSummarySchema),
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "plugin.remove",
    description:
      "Unregister a plugin and delete its stored data, settings and secrets. The built-in core plugin cannot be removed.",
    input: byId,
    output: z.strictObject({ id: pluginIdSchema, removed: z.literal(true) }),
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "plugin.action",
    description:
      "Run a plugin action on a task, or a board action without one. Actions run only for a human caller.",
    input: z.strictObject({
      plugin: pluginId,
      action: slugSchema.describe(
        "The action id from the plugin's manifest, like approve-merge, as the task card or the board offers it",
      ),
      steering: commandTextSchema.optional().describe("Instructions for this agent launch only"),
      expectedAgent: agentDestinationSchema
        .optional()
        .describe("Reject a changed agent role or runtime"),
      task: taskIdSchema
        .optional()
        .describe(
          "The task id, like M-3, as task_list or the board shows it; needed for every action but a board action",
        ),
      project: projectIdSchema
        .optional()
        .describe(
          "The project id, like aletha, of the board a board action runs on; without it every project",
        ),
    }),
    output: pluginActionResultSchema,
    mcp: false,
    human: true,
    positional: ["plugin", "action", "task"],
  }),
  defineCommand({
    name: "signal.send",
    description:
      "Tell the plugins that a person opened a task's page (task.opened) or a board (board.opened). Nothing is stored; each plugin hears the same task or board at most once a minute.",
    input: z.strictObject({
      name: signalNameSchema.describe("The signal: task.opened or board.opened"),
      task: taskIdSchema.optional().describe("The opened task, like B-14; needed for task.opened"),
      area: areaSchema
        .optional()
        .describe("The area of the opened board, like maintain; needed for board.opened"),
      project: projectIdSchema
        .optional()
        .describe("The project the opened board shows; without it the board shows every project"),
      process: pluginRefSchema
        .optional()
        .describe("The process the opened board shows, like core/maintain"),
    }),
    output: z.strictObject({ delivered: nonNegativeIntSchema }),
    mcp: false,
    human: true,
    positional: ["name"],
  }),
  defineCommand({
    name: "plugin.approve",
    description:
      "Approve every file of a plugin that runs code or shell commands, or changes a process, and enable it.",
    input: byId,
    output: pluginSummarySchema,
    mcp: false,
    human: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "plugin.file",
    description:
      "Show one file of a plugin as text, to read it before approving the plugin. Long files are cut.",
    input: z.strictObject({
      id: pluginId,
      path: nonBlankSchema.describe(
        "The file's path inside the plugin directory, like server.mjs, as plugin get lists it",
      ),
    }),
    output: pluginFileTextSchema,
    text: (file) => file.text,
    mcp: false,
    human: true,
    positional: ["id", "path"],
  }),
  defineCommand({
    name: "plugin.settings",
    description:
      "Show the values of a plugin's declared settings; a secret only says whether it is set.",
    input: byId,
    output: pluginSettingsViewSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "plugin.configure",
    description:
      "Change declared settings of a plugin. Each value is checked against the manifest; null resets a setting to its default.",
    input: z.strictObject({
      id: pluginId,
      project: projectIdSchema
        .optional()
        .describe("The project id, like aletha; needed for settings with scope project"),
      values: z
        .record(z.string(), pluginSettingValueSchema)
        .describe('The settings to change by key, like {"intervalMinutes": 30}'),
    }),
    output: pluginSettingsViewSchema,
    mcp: false,
    human: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "plugin.run",
    description:
      "Run a scheduled job of a loaded plugin now, or wait for the run in flight, and show its state.",
    input: z.strictObject({
      id: pluginId,
      job: nonBlankSchema.describe("The job id, like sync, as plugin get lists it under jobs"),
    }),
    output: pluginJobSchema,
    mcp: false,
    human: true,
    positional: ["id", "job"],
  }),
);
