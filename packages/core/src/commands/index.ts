import type { z } from "zod";
import type { AnyCommandDefinition } from "./define.ts";
import { agentCommands } from "./agents.ts";
import { diffCommands } from "./diff.ts";
import { feedbackCommands } from "./feedback.ts";
import { gateCommands } from "./gate.ts";
import { herdrCommands } from "./herdr.ts";
import { improveCommands } from "./improve.ts";
import { pluginCommands } from "./plugin.ts";
import { prCommands } from "./pr.ts";
import { projectCommands } from "./project.ts";
import { proofCommands } from "./proof.ts";
import { reviewCommands } from "./review.ts";
import { releaseCommands } from "./release.ts";
import { settingsCommands } from "./settings.ts";
import { skillCommands } from "./skill.ts";
import { specCommands } from "./spec.ts";
import { taskCommands } from "./task.ts";
import { t3Commands } from "./t3.ts";
import { viewCommands } from "./view.ts";

export * from "./define.ts";
export { diffFileEntrySchema, DIFF_PREVIEW_LINES } from "./diff.ts";
export type { DiffFileEntry } from "./diff.ts";
export { skillEntrySchema } from "./skill.ts";
export type { SkillEntry } from "./skill.ts";
export { MAX_TASK_EVENTS_PAGE, MAX_WAIT_MS, TASK_EVENTS_PAGE, TASK_GET_EVENTS } from "./task.ts";

/** Every command of the registry, keyed by name. */
export const definitions = {
  ...projectCommands,
  ...taskCommands,
  ...specCommands,
  ...gateCommands,
  ...proofCommands,
  ...reviewCommands,
  ...feedbackCommands,
  ...prCommands,
  ...diffCommands,
  ...pluginCommands,
  ...skillCommands,
  ...improveCommands,
  ...viewCommands,
  ...agentCommands,
  ...t3Commands,
  ...herdrCommands,
  ...settingsCommands,
  ...releaseCommands,
} satisfies Readonly<Record<string, AnyCommandDefinition>>;

export type Definitions = typeof definitions;
export type CommandName = keyof Definitions;
/** What a caller sends (defaults not yet applied). */
export type CommandInput<N extends CommandName> = z.input<Definitions[N]["input"]>;
/** What a handler receives after parsing. */
export type CommandParsedInput<N extends CommandName> = z.output<Definitions[N]["input"]>;
/** What a command returns. */
export type CommandOutput<N extends CommandName> = z.output<Definitions[N]["output"]>;

export const COMMAND_NAMES = Object.keys(definitions) as CommandName[];

export function isCommandName(name: string): name is CommandName {
  return Object.hasOwn(definitions, name);
}

/** The definition of `name`, typed as the general shape for generic surfaces (MCP, CLI). */
export function definitionOf(name: CommandName): AnyCommandDefinition {
  return definitions[name];
}
