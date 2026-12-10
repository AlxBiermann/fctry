import { z } from "zod";
import { actionViaSchema, pluginScopeSchema, pluginStateSchema, prStateSchema } from "../enums.ts";
import { EVENT_TYPES } from "../events.ts";
import { PLUGIN_COMMAND_PATTERN, pluginIdSchema, pluginRefSchema, slugSchema } from "../ids.ts";
import {
  commandTextSchema,
  harnessSchema,
  nonBlankSchema,
  sha256Schema,
  timestampSchema,
} from "./common.ts";
import { gateCheckConfigSchema } from "./gate.ts";
import { processPatchSchema } from "./process.ts";

export const PLUGIN_MANIFEST_FILE = "fctry-plugin.json";
/** Files whose sha256 change resets a plugin's approval. */
export const APPROVAL_FILES = [PLUGIN_MANIFEST_FILE, "server.mjs", "ui.mjs"] as const;

/** A relative path inside the plugin directory. */
const pluginPathSchema = z
  .string()
  .min(1, "must not be empty")
  .refine(
    (path) => !path.startsWith("/") && !path.split("/").includes(".."),
    "must be a relative path inside the plugin",
  );

/** A custom element tag. */
const elementSchema = z
  .string()
  .regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)+$/, "expected a custom element tag like fctry-<plugin>-card");

/** A human-triggered command (`Approve and merge`). */
export const pluginActionSchema = z.strictObject({
  id: slugSchema,
  title: nonBlankSchema,
  appliesTo: z.strictObject({
    process: pluginRefSchema,
    stages: z.array(slugSchema).optional(),
  }),
  /**
   * A shell command with `{task.id}`-style placeholders, shell-quoted when inserted. With
   * `via: "command"` the name of a command of this plugin (`<pluginId>.<verb>`), called with
   * `{ id: <task id> }`; the action is offered only while that command is registered.
   */
  run: commandTextSchema,
  via: actionViaSchema,
  confirm: z.boolean().optional(),
  onSuccess: z.strictObject({ prState: prStateSchema.optional() }).optional(),
});
export type PluginAction = z.infer<typeof pluginActionSchema>;

/** A way to start an agent on a task; the harness defaults to the project's. */
export const launcherSchema = z.strictObject({
  id: slugSchema,
  title: nonBlankSchema,
  harness: harnessSchema.optional(),
  prompt: nonBlankSchema,
});
export type Launcher = z.infer<typeof launcherSchema>;

export const pluginHookSchema = z.strictObject({
  on: z.enum([...EVENT_TYPES, "*"], { error: "must be an event type or *" }),
  run: commandTextSchema,
});
export type PluginHook = z.infer<typeof pluginHookSchema>;

export const pluginViewSchema = z.strictObject({
  id: slugSchema,
  title: nonBlankSchema,
  element: elementSchema,
});
export type PluginView = z.infer<typeof pluginViewSchema>;

export const pluginTabSchema = z.strictObject({
  id: slugSchema,
  title: nonBlankSchema,
  element: elementSchema,
  processes: z.array(pluginRefSchema).optional(),
});
export type PluginTab = z.infer<typeof pluginTabSchema>;

/** The six skills of fctry itself every harness gets as entry points (`/fctry:<name>`, MCP prompts). */
export const ENTRY_SKILLS = [
  "start",
  "pause",
  "continue",
  "plugins",
  "projects",
  "intake",
] as const;
export type EntrySkill = (typeof ENTRY_SKILLS)[number];

/** `fctry-plugin.json`. */
export const pluginManifestSchema = z
  .strictObject({
    schema: z.literal(1),
    id: pluginIdSchema,
    name: nonBlankSchema,
    version: nonBlankSchema,
    description: z.string().optional(),
    minFctryVersion: nonBlankSchema.optional(),
    processes: z.array(pluginPathSchema).optional(),
    patches: z.array(processPatchSchema).optional(),
    gateChecks: z.array(gateCheckConfigSchema).optional(),
    actions: z.array(pluginActionSchema).optional(),
    launchers: z.array(launcherSchema).optional(),
    hooks: z.array(pluginHookSchema).optional(),
    /** Always `server.mjs` at the plugin root, so the approval hash covers it. */
    server: z.literal("server.mjs").optional(),
    /** Always `ui.mjs` at the plugin root, so the approval hash covers it. */
    ui: z.literal("ui.mjs").optional(),
    cards: z.record(slugSchema, elementSchema).optional(),
    views: z.array(pluginViewSchema).optional(),
    tabs: z.array(pluginTabSchema).optional(),
    /** The skill `skills/<id>/SKILL.md` is an entry skill: `/fctry:<id>` in a harness and the MCP prompt `<id>`. */
    entrySkill: z.literal(true).optional(),
  })
  .superRefine((manifest, ctx) => {
    const prefix = `fctry-${manifest.id}-`;
    const check = (element: string, path: (string | number)[]) => {
      if (!element.startsWith(prefix)) {
        ctx.addIssue({ code: "custom", path, message: `must start with ${prefix}` });
      }
    };
    for (const [name, element] of Object.entries(manifest.cards ?? {}))
      check(element, ["cards", name]);
    manifest.views?.forEach((view, index) => {
      check(view.element, ["views", index, "element"]);
    });
    manifest.tabs?.forEach((tab, index) => {
      check(tab.element, ["tabs", index, "element"]);
    });
    manifest.actions?.forEach((action, index) => {
      if (action.via !== "command") return;
      if (PLUGIN_COMMAND_PATTERN.exec(action.run)?.[1] !== manifest.id) {
        ctx.addIssue({
          code: "custom",
          path: ["actions", index, "run"],
          message: `must name a command of this plugin, ${manifest.id}.<verb>`,
        });
      }
    });
    if (manifest.entrySkill === true && (ENTRY_SKILLS as readonly string[]).includes(manifest.id)) {
      ctx.addIssue({
        code: "custom",
        path: ["entrySkill"],
        message: `${manifest.id} is an entry skill of fctry itself`,
      });
    }
  });
export type PluginManifest = z.infer<typeof pluginManifestSchema>;

/** Whether a manifest needs a human's approval before it can be enabled. */
export function needsApproval(manifest: PluginManifest): boolean {
  return (
    manifest.server !== undefined ||
    manifest.ui !== undefined ||
    (manifest.hooks?.length ?? 0) > 0 ||
    (manifest.patches?.length ?? 0) > 0
  );
}

/** A row of `plugins`. */
export const pluginRecordSchema = z.strictObject({
  id: pluginIdSchema,
  scope: pluginScopeSchema,
  /** The project of a project plugin; null otherwise. */
  projectId: z.string().nullable(),
  path: z.string(),
  version: z.string(),
  enabled: z.boolean(),
  approved: z.boolean(),
  state: pluginStateSchema,
  error: z.string().nullable(),
  loadedAt: timestampSchema.nullable(),
});
export type PluginRecord = z.infer<typeof pluginRecordSchema>;

/** A plugin as `plugin.list` returns it. */
export const pluginSummarySchema = pluginRecordSchema.extend({
  name: z.string(),
  description: z.string().nullable(),
  /** The manifest has `server`, `ui`, `hooks` or `patches`. */
  needsApproval: z.boolean(),
});
export type PluginSummary = z.infer<typeof pluginSummarySchema>;

export const pluginFileSchema = z.strictObject({
  path: z.string(),
  size: z.int().nonnegative(),
  sha256: sha256Schema,
});
export type PluginFile = z.infer<typeof pluginFileSchema>;

/** `plugin.get`: the summary, its manifest (null when it does not parse) and its files. */
export const pluginDetailSchema = pluginSummarySchema.extend({
  manifest: pluginManifestSchema.nullable(),
  files: z.array(pluginFileSchema),
  /** Process refs the plugin adds. */
  processes: z.array(z.string()),
  /** Skill names under `skills/`. */
  skills: z.array(z.string()),
});
export type PluginDetail = z.infer<typeof pluginDetailSchema>;

/** `plugin.validate`. */
export const pluginValidationSchema = z.strictObject({
  ok: z.boolean(),
  problems: z.array(z.strictObject({ path: z.string(), message: z.string() })),
});
export type PluginValidation = z.infer<typeof pluginValidationSchema>;

/** `plugin.action`: the command's exit code and last 40 lines (also stored as a `task.note`). */
export const pluginActionResultSchema = z.strictObject({
  plugin: z.string(),
  action: z.string(),
  via: actionViaSchema,
  exitCode: z.int().nullable(),
  lines: z.array(z.string()),
  /** `The command failed. Its terminal is still open in herdr.` and similar; null on success. */
  message: z.string().nullable(),
});
export type PluginActionResult = z.infer<typeof pluginActionResultSchema>;
