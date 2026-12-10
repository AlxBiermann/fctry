import { z } from "zod";
import { projectIdSchema } from "../ids.ts";
import { agentsViewSchema } from "../schemas/agents.ts";
import { configSchema, settingsPatchSchema, settingsViewSchema } from "../schemas/config.ts";
import { commandGroup, defineCommand } from "./define.ts";

export const settingsCommands = commandGroup(
  defineCommand({
    name: "settings.get",
    description: "Read the daemon settings, its home, version and skills root.",
    input: z.strictObject({}),
    output: settingsViewSchema,
    mcp: false,
  }),
  defineCommand({
    name: "settings.set",
    description:
      "Change the port, the herdr toggle, the launchers, the agents or the settings of new projects in config.json.",
    input: settingsPatchSchema,
    output: configSchema,
    mcp: false,
    human: true,
  }),
  defineCommand({
    name: "settings.agents",
    description:
      "List the processes with the harness of each role and the model hints of each stage, for all projects or for one project.",
    input: z.strictObject({
      project: projectIdSchema
        .optional()
        .describe("A project id to show its effective values; all projects without it"),
    }),
    output: agentsViewSchema,
    mcp: false,
  }),
);
