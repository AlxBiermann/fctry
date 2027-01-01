import { z } from "zod";
import {
  type ActionPlacement,
  actionPlacementSchema,
  actionViaSchema,
  pluginScopeSchema,
  pluginStateSchema,
  prStateSchema,
} from "../enums.ts";
import { eventSubscriptionSchema } from "../events.ts";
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
import { runtimeContributionSchema } from "./agents.ts";

export const PLUGIN_MANIFEST_FILE = "fctry-plugin.json";
/**
 * Files above this size are listed but not covered by the approval hash (`covered: false`); so
 * are `node_modules`, `.git` and every file or directory whose name starts with a dot, which are
 * not listed at all.
 */
export const PLUGIN_APPROVAL_FILE_CAP_BYTES = 1_048_576;
/** How much of one file `plugin.file` returns. */
export const PLUGIN_FILE_TEXT_CAP_BYTES = 262_144;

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
   * `{ id: <task id> }` (a board action with `{ project? }`); the action is offered only while
   * that command is registered. For `via: "agent"`, the id of a launcher of this plugin.
   */
  run: commandTextSchema,
  via: actionViaSchema,
  confirm: z.boolean().optional(),
  onSuccess: z.strictObject({ prState: prStateSchema.optional() }).optional(),
  /**
   * Where the action is offered; `["card", "detail"]` without it. `board` puts it at the top of
   * the board of `appliesTo.process`, run without a task: it stands alone, needs
   * `via: "command"` and takes neither `stages` nor `onSuccess`.
   */
  placement: z.array(actionPlacementSchema).min(1, "must name at least one place").optional(),
});
export type PluginAction = z.infer<typeof pluginActionSchema>;

const DEFAULT_PLACEMENT: readonly ActionPlacement[] = ["card", "detail"];

/** Where an action is offered: its `placement`, else on the card and the detail page. */
export function placementOf(action: PluginAction): readonly ActionPlacement[] {
  return action.placement ?? DEFAULT_PLACEMENT;
}

/**
 * A button on the plugin's settings page: a human clicks it and runs the plugin's own command `command`
 * (`<pluginId>.<verb>`, registered with `human: true`) with the input `{}`.
 */
export const pluginButtonSchema = z.strictObject({
  command: nonBlankSchema,
  title: nonBlankSchema,
  /** One sentence beside the button. */
  help: z.string().optional(),
});
export type PluginButton = z.infer<typeof pluginButtonSchema>;

/** A way to start an agent on a task; the harness defaults to the project's. */
export const launcherSchema = z.strictObject({
  id: slugSchema,
  title: nonBlankSchema,
  harness: harnessSchema.optional(),
  prompt: nonBlankSchema,
});
export type Launcher = z.infer<typeof launcherSchema>;

export const pluginHookSchema = z.strictObject({
  /** An event type, a plugin event of another plugin (`github.synced`) or `*`. */
  on: eventSubscriptionSchema,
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

/** The plugin's own part of its settings page (Settings, Plugins): a custom element of `ui.mjs`. */
export const pluginSettingsPageSchema = z.strictObject({ element: elementSchema });
export type PluginSettingsPage = z.infer<typeof pluginSettingsPageSchema>;

/** The key of a declared setting: camelCase, as the plugin reads it from `settings.get()`. */
const settingKeySchema = z
  .string()
  .regex(/^[a-z][a-zA-Z0-9]*$/, "expected a camelCase key like intervalMinutes");

const settingBase = {
  key: settingKeySchema,
  label: nonBlankSchema,
  /** One or two sentences under the control. */
  help: z.string().optional(),
  /** `project`: one value per project; otherwise one value for the whole plugin. */
  scope: z.literal("project").optional(),
};

/** A setting the plugin declares; the plugin's settings page renders a form from these. */
export const pluginSettingSchema = z.discriminatedUnion("type", [
  z.strictObject({ ...settingBase, type: z.literal("string"), default: z.string().optional() }),
  z.strictObject({
    ...settingBase,
    type: z.literal("number"),
    default: z.number().optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    integer: z.boolean().optional(),
  }),
  z.strictObject({ ...settingBase, type: z.literal("boolean"), default: z.boolean().optional() }),
  z.strictObject({
    ...settingBase,
    type: z.literal("select"),
    options: z
      .array(z.strictObject({ value: nonBlankSchema, label: nonBlankSchema }))
      .min(1, "needs at least one option"),
    default: z.string().optional(),
  }),
  /** Kept in the plugin's secret file, never returned by a command; only whether it is set. */
  z.strictObject({ ...settingBase, type: z.literal("secret") }),
]);
export type PluginSetting = z.infer<typeof pluginSettingSchema>;

/** A setting's value; null when it has none (no stored value and no default). */
export const pluginSettingValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export type PluginSettingValue = z.infer<typeof pluginSettingValueSchema>;

/**
 * `value` checked against `setting`: the value to store, or one sentence why not. A string is
 * trimmed; an empty string, like null, clears the setting.
 */
export function checkSettingValue(
  setting: PluginSetting,
  value: unknown,
): { ok: true; value: PluginSettingValue } | { ok: false; message: string } {
  const fail = (message: string) => ({ ok: false as const, message: `${setting.key}: ${message}` });
  if (value === null) return { ok: true, value: null };
  switch (setting.type) {
    case "boolean":
      return typeof value === "boolean" ? { ok: true, value } : fail("expected true or false");
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) return fail("expected a number");
      if (setting.integer === true && !Number.isInteger(value)) {
        return fail("expected a whole number");
      }
      if (setting.min !== undefined && value < setting.min) {
        return fail(`must be at least ${String(setting.min)}`);
      }
      if (setting.max !== undefined && value > setting.max) {
        return fail(`must be at most ${String(setting.max)}`);
      }
      return { ok: true, value };
    }
    case "select":
      if (typeof value !== "string" || !setting.options.some((option) => option.value === value)) {
        return fail(`expected one of ${setting.options.map((option) => option.value).join(", ")}`);
      }
      return { ok: true, value };
    case "string":
    case "secret": {
      if (typeof value !== "string") return fail("expected text");
      const text = value.trim();
      return { ok: true, value: text === "" ? null : text };
    }
  }
}

/** A minimal `x.y.z` comparison: negative when `a` is older than `b`; a pre-release tag is ignored. */
export function compareVersions(a: string, b: string): number {
  const parts = (version: string) =>
    (/^\D*(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(version) ?? [])
      .slice(1, 4)
      // An optional group that did not match is undefined.
      .map((part: string | undefined) => Number(part ?? 0));
  const left = parts(a);
  const right = parts(b);
  for (let index = 0; index < 3; index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** The eight skills of fctry itself every harness gets as entry points (`/fctry:<name>`, MCP prompts). */
export const ENTRY_SKILLS = [
  "start",
  "pause",
  "continue",
  "plugins",
  "projects",
  "gate",
  "intake",
  "retro",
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
    /** The oldest fctry this plugin runs on (`0.2.0`); an older daemon refuses to load it. */
    minFctryVersion: z
      .string()
      .regex(/^\d+\.\d+\.\d+/, "expected a version like 0.2.0")
      .optional(),
    processes: z.array(pluginPathSchema).optional(),
    patches: z.array(processPatchSchema).optional(),
    gateChecks: z.array(gateCheckConfigSchema).optional(),
    actions: z.array(pluginActionSchema).optional(),
    launchers: z.array(launcherSchema).optional(),
    hooks: z.array(pluginHookSchema).optional(),
    /** Always `server.mjs` at the plugin root; it may import other files of the plugin. */
    server: z.literal("server.mjs").optional(),
    /** One managed role provider, implemented in server.mjs with agents.register. */
    agentRuntime: runtimeContributionSchema.optional(),
    /** Always `ui.mjs` at the plugin root. */
    ui: z.literal("ui.mjs").optional(),
    settings: z.array(pluginSettingSchema).optional(),
    buttons: z.array(pluginButtonSchema).optional(),
    settingsPage: pluginSettingsPageSchema.optional(),
    cards: z.record(slugSchema, elementSchema).optional(),
    views: z.array(pluginViewSchema).optional(),
    tabs: z.array(pluginTabSchema).optional(),
    /** The skill `skills/<id>/SKILL.md` is an entry skill: `/fctry:<id>` in a harness and the MCP prompt `<id>`. */
    entrySkill: z.literal(true).optional(),
  })
  .superRefine((manifest, ctx) => {
    if (manifest.agentRuntime && manifest.server === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["agentRuntime"],
        message: "an agent runtime requires server.mjs",
      });
    }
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
    if (manifest.settingsPage !== undefined)
      check(manifest.settingsPage.element, ["settingsPage", "element"]);
    manifest.actions?.forEach((action, index) => {
      const issue = (field: string, message: string) => {
        ctx.addIssue({ code: "custom", path: ["actions", index, field], message });
      };
      if (action.placement?.includes("board") === true) {
        if (action.placement.length > 1) {
          issue("placement", "board stands alone: a board action runs without a task");
        }
        if (action.via !== "command") issue("via", 'a board action needs via "command"');
        if (action.appliesTo.stages !== undefined) {
          issue("appliesTo", "a board action takes no stages");
        }
        if (action.onSuccess !== undefined) issue("onSuccess", "a board action has no task");
      }
      if (new Set(action.placement).size !== (action.placement?.length ?? 0)) {
        issue("placement", "names a place twice");
      }
      if (action.via === "agent") {
        if (manifest.launchers?.filter((item) => item.id === action.run).length !== 1)
          issue("run", "an agent action must name exactly one launcher in this plugin");
        if (action.onSuccess !== undefined)
          issue("onSuccess", "launching a turn cannot change PR state");
      }
      if (action.via !== "command") return;
      if (PLUGIN_COMMAND_PATTERN.exec(action.run)?.[1] !== manifest.id) {
        ctx.addIssue({
          code: "custom",
          path: ["actions", index, "run"],
          message: `must name a command of this plugin, ${manifest.id}.<verb>`,
        });
      }
    });
    const commands = new Set<string>();
    manifest.buttons?.forEach((button, index) => {
      if (PLUGIN_COMMAND_PATTERN.exec(button.command)?.[1] !== manifest.id) {
        ctx.addIssue({
          code: "custom",
          path: ["buttons", index, "command"],
          message: `must name a command of this plugin, ${manifest.id}.<verb>`,
        });
      } else if (commands.has(button.command)) {
        ctx.addIssue({
          code: "custom",
          path: ["buttons", index, "command"],
          message: `${button.command} has a button already`,
        });
      }
      commands.add(button.command);
    });
    const keys = new Set<string>();
    manifest.settings?.forEach((setting, index) => {
      if (keys.has(setting.key)) {
        ctx.addIssue({
          code: "custom",
          path: ["settings", index, "key"],
          message: `${setting.key} is declared twice`,
        });
      }
      keys.add(setting.key);
      if (setting.type !== "secret" && setting.default !== undefined) {
        const checked = checkSettingValue(setting, setting.default);
        if (!checked.ok) {
          ctx.addIssue({
            code: "custom",
            path: ["settings", index, "default"],
            message: checked.message,
          });
        }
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

/**
 * Whether a manifest needs a human's approval before it can be enabled: it runs code or shell
 * (server, ui, hooks, gate checks, actions, launchers) or changes a process (patches).
 */
export function needsApproval(manifest: PluginManifest): boolean {
  return (
    manifest.server !== undefined ||
    manifest.ui !== undefined ||
    (manifest.hooks?.length ?? 0) > 0 ||
    (manifest.patches?.length ?? 0) > 0 ||
    (manifest.gateChecks?.length ?? 0) > 0 ||
    (manifest.actions?.length ?? 0) > 0 ||
    (manifest.launchers?.length ?? 0) > 0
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
  /** The manifest runs code or shell or changes a process (see `needsApproval`). */
  needsApproval: z.boolean(),
  /**
   * Why a plugin that needs approval is not approved, one or two sentences (`Changed since
   * approval: server.mjs, lib/api.mjs (new).`); null when it is approved or needs none.
   */
  approvalReason: z.string().nullable(),
});
export type PluginSummary = z.infer<typeof pluginSummarySchema>;

export const pluginFileSchema = z.strictObject({
  path: z.string(),
  size: z.int().nonnegative(),
  sha256: sha256Schema,
  /** Inside the approval hash; false only for a file above `PLUGIN_APPROVAL_FILE_CAP_BYTES`. */
  covered: z.boolean(),
});
export type PluginFile = z.infer<typeof pluginFileSchema>;

/** A declared setting's state: `set` when a value is stored; a secret's `value` is always null. */
export const pluginSettingStateSchema = z.strictObject({
  /** The stored value, else the default, else null. */
  value: pluginSettingValueSchema,
  set: z.boolean(),
});
export type PluginSettingState = z.infer<typeof pluginSettingStateSchema>;

/** The values of a plugin's declared settings (`plugin.settings`, `plugin.configure`). */
export const pluginSettingsViewSchema = z.strictObject({
  /** Every setting without `scope`, by key. */
  values: z.record(z.string(), pluginSettingStateSchema),
  /** Every `scope: "project"` setting, by project id, then key; each project the plugin serves. */
  projects: z.record(z.string(), z.record(z.string(), pluginSettingStateSchema)),
});
export type PluginSettingsView = z.infer<typeof pluginSettingsViewSchema>;

/** A scheduled job of a loaded plugin (`plugin.get`, `plugin.run`). */
export const pluginJobSchema = z.strictObject({
  id: z.string(),
  /** Minutes between automatic runs; 0 runs it only on request. */
  everyMinutes: z.number(),
  running: z.boolean(),
  lastRunAt: timestampSchema.nullable(),
  lastDurationMs: z.int().nonnegative().nullable(),
  /** The message of the last run when it failed; null when it went through. */
  lastError: z.string().nullable(),
  nextRunAt: timestampSchema.nullable(),
});
export type PluginJob = z.infer<typeof pluginJobSchema>;

/** A declared button as `plugin.get` shows it. */
export const pluginButtonStateSchema = z.strictObject({
  command: z.string(),
  title: z.string(),
  help: z.string().nullable(),
  /** The plugin is loaded and its server registered `command` with `human: true`. */
  available: z.boolean(),
  /** Why it cannot be used now (`Enable the plugin to use this.`); null when available. */
  reason: z.string().nullable(),
});
export type PluginButtonState = z.infer<typeof pluginButtonStateSchema>;

/** `plugin.get`: the summary, its manifest (null when it does not parse) and its files. */
export const pluginDetailSchema = pluginSummarySchema.extend({
  manifest: pluginManifestSchema.nullable(),
  /** Every file of the plugin directory by path, sorted (see `PLUGIN_APPROVAL_FILE_CAP_BYTES`). */
  files: z.array(pluginFileSchema),
  settings: pluginSettingsViewSchema,
  /** The scheduled jobs while the plugin is loaded; empty otherwise. */
  jobs: z.array(pluginJobSchema),
  /** The manifest's buttons, in order. */
  buttons: z.array(pluginButtonStateSchema),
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

/** `plugin.file`: one file of a plugin as text, for reading it before approval. */
export const pluginFileTextSchema = z.strictObject({
  path: z.string(),
  /** The text, cut at `PLUGIN_FILE_TEXT_CAP_BYTES`; empty for a binary file. */
  text: z.string(),
  truncated: z.boolean(),
  /** The file holds a NUL byte, so it is not shown as text. */
  binary: z.boolean(),
});
export type PluginFileText = z.infer<typeof pluginFileTextSchema>;
