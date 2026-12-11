import { z } from "zod";
import type { SessionRole } from "./enums.ts";

/** A kebab-case slug: project ids, check ids, stage ids, skill names. */
export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** A plugin id: a slug that starts with a letter. */
export const PLUGIN_ID_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
/** A plugin-defined task kind. */
export const KIND_PATTERN = /^[a-z][a-z0-9-]*$/;
/** The `idPrefix` of a process. */
export const ID_PREFIX_PATTERN = /^[A-Z]{1,3}$/;
/** A task id `<prefix>-<n>`. */
export const TASK_ID_PATTERN = /^([A-Z]{1,3})-([1-9]\d*)$/;
/** A proof criterion id `P<n>`. */
export const CRITERION_ID_PATTERN = /^P[1-9]\d*$/;
/** A review finding id `R<round>-F<n>`. */
export const FINDING_ID_PATTERN = /^R([1-9]\d*)-F([1-9]\d*)$/;
/** A process or skill reference `<pluginId>/<id>`. */
export const PLUGIN_REF_PATTERN = /^([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\/([a-z0-9]+(?:-[a-z0-9]+)*)$/;
/** A plugin-qualified guard or check id `<pluginId>:<id>`. */
export const QUALIFIED_ID_PATTERN = /^([a-z][a-z0-9]*(?:-[a-z0-9]+)*):([a-z0-9]+(?:-[a-z0-9]+)*)$/;
/** A plugin command name `<pluginId>.<verb>`. */
export const PLUGIN_COMMAND_PATTERN = /^([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\.([a-z][a-z0-9-]*)$/;
/** An herdr agent name. */
export const HERDR_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
/** A review resolution: `fixed`, `ticket:<ref>` or `wontfix: <reason>`. */
export const RESOLUTION_PATTERN = /^(fixed|ticket:\S+|wontfix: \S.*)$/;
export const RESOLUTION_MESSAGE = 'must be "fixed", "ticket:<ref>", or "wontfix: <reason>"';

/** The built-in plugin. */
export const CORE_PLUGIN_ID = "core";

export const slugSchema = z.string().regex(SLUG_PATTERN, "expected a kebab-case id (a-z, 0-9, -)");
export const projectIdSchema = slugSchema;
export const checkIdSchema = slugSchema;
export const pluginIdSchema = z
  .string()
  .regex(PLUGIN_ID_PATTERN, "expected a kebab-case id that starts with a letter");
export const kindSchema = z
  .string()
  .regex(KIND_PATTERN, "expected a kind (a-z, 0-9, -, starting with a letter)");
export const idPrefixSchema = z
  .string()
  .regex(ID_PREFIX_PATTERN, "expected 1 to 3 uppercase letters");
export const taskIdSchema = z.string().regex(TASK_ID_PATTERN, "expected a task id like B-14");
export const criterionIdSchema = z
  .string()
  .regex(CRITERION_ID_PATTERN, "expected a criterion id like P1");
export const findingIdSchema = z
  .string()
  .regex(FINDING_ID_PATTERN, "expected a finding id like R1-F2");
export const pluginRefSchema = z
  .string()
  .regex(PLUGIN_REF_PATTERN, "expected <pluginId>/<id>, for example core/build");
export const resolutionSchema = z.string().regex(RESOLUTION_PATTERN, RESOLUTION_MESSAGE);

/** Who made a call: the UI, the CLI, an agent over MCP, a plugin, or the daemon itself. */
export type Actor = "ui" | "cli" | "agent" | "system" | `plugin:${string}`;
export const ACTOR_PATTERN = /^(ui|cli|agent|system|plugin:[a-z][a-z0-9]*(-[a-z0-9]+)*)$/;
export const actorSchema = z
  .string()
  .regex(ACTOR_PATTERN, "expected ui, cli, agent, system or plugin:<id>")
  .transform((value) => value as Actor);
/**
 * "Human" means `ui` or `cli`. A visibility rule that keeps cooperating agents and accidental
 * calls out of a human's decisions, not a security boundary: any process of the same user can
 * send `x-fctry-actor: cli`. The daemon takes a request without the header as `agent`, and the
 * CLI sends `cli` only from a terminal without an agent marker.
 */
export function isHuman(actor: Actor): boolean {
  return actor === "ui" || actor === "cli";
}
export function pluginActor(pluginId: string): Actor {
  return `plugin:${pluginId}`;
}

/**
 * `text` as a slug: lower case, every run of characters other than a-z and 0-9 one dash, no dash
 * at either end, cut to `max` characters (and again without a trailing dash).
 */
export function slugify(text: string, max = Number.POSITIVE_INFINITY): string {
  const slug = text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.slice(0, max).replace(/-+$/, "");
}

export function formatTaskId(prefix: string, n: number): string {
  return `${prefix}-${String(n)}`;
}

/** The prefix and number of a task id; null when `id` is none. */
export function parseTaskId(id: string): { prefix: string; n: number } | null {
  const match = TASK_ID_PATTERN.exec(id);
  if (match?.[1] === undefined || match[2] === undefined) return null;
  return { prefix: match[1], n: Number(match[2]) };
}

/** The `meta` key holding the last number given out for `prefix`. */
export function counterKey(prefix: string): string {
  return `counter:${prefix}`;
}

/** The `meta` counter that orders plugin enables (patches apply in this order). */
export const PLUGIN_ENABLE_COUNTER_KEY = counterKey("plugin-enable");

/** The `meta` key holding a plugin's approval: `{"files": {path: sha256}}` of every covered file. */
export function pluginApprovedShaKey(pluginId: string): string {
  return `plugin:${pluginId}:approved-sha`;
}

/** The `meta` key holding the fctry version a plugin's approval was taken or last moved under. */
export function pluginApprovedVersionKey(pluginId: string): string {
  return `plugin:${pluginId}:approved-version`;
}

/** The `meta` key holding the `counter:plugin-enable` value taken when the plugin was enabled. */
export function pluginEnabledSeqKey(pluginId: string): string {
  return `plugin:${pluginId}:enabled-seq`;
}

export function formatFindingId(round: number, n: number): string {
  return `R${String(round)}-F${String(n)}`;
}

/** The branch of a `worktree: "branch"` task: `fctry/<task-id-lowercase>-<title-slug-max-40>`. */
export function taskBranch(taskId: string, title: string): string {
  const slug = slugify(title, 40);
  return slug === "" ? `fctry/${taskId.toLowerCase()}` : `fctry/${taskId.toLowerCase()}-${slug}`;
}

/** The herdr-app space of a task's agents and actions: `fctry-b14`. */
export function herdrSpaceId(taskId: string): string {
  return `fctry-${taskId.toLowerCase().replace("-", "")}`;
}

/** The herdr agent of a task's role: `fctry-b14-w`, `fctry-b14-r`. */
export function herdrAgentName(taskId: string, role: SessionRole): string {
  return `${herdrSpaceId(taskId)}-${role === "reviewer" ? "r" : "w"}`;
}

export function formatRef(pluginId: string, id: string): string {
  return `${pluginId}/${id}`;
}

/** The plugin and id of `<pluginId>/<id>`; null when `ref` is none. */
export function parseRef(ref: string): { pluginId: string; id: string } | null {
  const match = PLUGIN_REF_PATTERN.exec(ref);
  if (match?.[1] === undefined || match[2] === undefined) return null;
  return { pluginId: match[1], id: match[2] };
}

export function qualifiedId(pluginId: string, id: string): string {
  return `${pluginId}:${id}`;
}

export function skillUri(pluginId: string, skillName: string, file = "SKILL.md"): string {
  return `skill://${pluginId}/${skillName}/${file}`;
}

/** The MCP tool name of a command: `task.start` becomes `task_start`. */
export function toolName(commandName: string): string {
  return commandName.replaceAll(".", "_");
}
