import { z } from "zod";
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
      "Change the port, the herdr toggle, the launchers or the settings of new projects in config.json.",
    input: settingsPatchSchema,
    output: configSchema,
    mcp: false,
  }),
);
