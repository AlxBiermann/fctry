import { z } from "zod";
import { nonBlankSchema } from "../schemas/common.ts";
import { commandGroup, defineCommand } from "./define.ts";

/** A skill of an enabled plugin. */
export const skillEntrySchema = z.strictObject({
  /** `skill://<pluginId>/<skillName>/SKILL.md`. */
  uri: z.string(),
  name: z.string(),
  description: z.string(),
  plugin: z.string(),
});
export type SkillEntry = z.infer<typeof skillEntrySchema>;

export const skillCommands = commandGroup(
  defineCommand({
    name: "skill.list",
    description: "List the skills of the enabled plugins.",
    input: z.strictObject({}),
    output: z.array(skillEntrySchema),
    mcp: true,
  }),
  defineCommand({
    name: "skill.read",
    description: "Read a skill file by URI, for example skill://core/build/SKILL.md.",
    input: z.strictObject({
      uri: nonBlankSchema.describe(
        "The skill file URI from skill_list, like skill://core/build/SKILL.md",
      ),
    }),
    output: z.strictObject({ uri: z.string(), text: z.string() }),
    mcp: true,
    positional: ["uri"],
  }),
);
