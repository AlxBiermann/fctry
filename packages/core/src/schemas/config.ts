import { z } from "zod";
import { DEFAULT_HARNESS, DEFAULT_PORT, herdrClientSchema } from "../enums.ts";
import { agentsPatchSchema, agentsSchema } from "./agents.ts";
import { harnessSchema } from "./common.ts";
import { launcherSchema } from "./plugin.ts";
import { projectSettingsPatchSchema, projectSettingsSchema } from "./project.ts";
import type { Launcher } from "./plugin.ts";

/** The launchers `config.json` holds until a human edits them. */
export const DEFAULT_LAUNCHERS: readonly Launcher[] = [
  { id: "start", title: "Start", prompt: "/fctry:start {task.id}" },
  { id: "continue", title: "Continue", prompt: "/fctry:continue {task.id}" },
  { id: "review", title: "Review", prompt: "/fctry:start {task.id} reviewer" },
];

export const portSchema = z.int().min(1).max(65_535);

/**
 * `config.projectDefaults`: what `project.add` gives a new project, its harness and settings.
 * Agent values for all projects live in `config.agents` and apply to every project at once.
 */
export const projectDefaultsSchema = projectSettingsSchema.omit({ agents: true }).extend({
  harness: harnessSchema.default(DEFAULT_HARNESS),
});
export type ProjectDefaults = z.infer<typeof projectDefaultsSchema>;

export const projectDefaultsPatchSchema = projectSettingsPatchSchema
  .omit({ agents: true })
  .extend({ harness: harnessSchema.optional() });
export type ProjectDefaultsPatch = z.infer<typeof projectDefaultsPatchSchema>;

/** `~/.fctry/config.json`; missing keys take their defaults. */
export const configSchema = z.strictObject({
  port: portSchema.default(DEFAULT_PORT),
  herdr: z
    .strictObject({
      enabled: z.boolean().default(false),
      client: herdrClientSchema.default("herdr"),
    })
    .prefault({}),
  launchers: z.array(launcherSchema).default(() => [...DEFAULT_LAUNCHERS]),
  /** What `project.add` gives a new project. */
  projectDefaults: projectDefaultsSchema.prefault({}),
  /** Agent values for all projects; a project's `settings.agents` wins over them. */
  agents: agentsSchema.default({}),
});
export type Config = z.infer<typeof configSchema>;

/** `settings.get`: the config plus what the CLI and the stdio MCP server need to know. */
export const settingsViewSchema = z.strictObject({
  config: configSchema,
  home: z.string(),
  version: z.string(),
  /** `<home>/run/skills`: the materialised skills of every enabled plugin. */
  skillsRoot: z.string(),
  /** The directory holding the six entry skills (`<skillsRoot>/core`). */
  entrySkillsDir: z.string(),
  herdr: z.strictObject({
    /** `herdr --version` succeeded. */
    available: z.boolean(),
    version: z.string().nullable(),
  }),
  herdrApp: z.strictObject({
    /** `herdr-app --version` and `hc --version` both succeeded. */
    available: z.boolean(),
    /** `herdr-app 0.1.20 with hc 0.1.23`. */
    version: z.string().nullable(),
  }),
});
export type SettingsView = z.infer<typeof settingsViewSchema>;

/** `settings.set`: the keys to change. */
export const settingsPatchSchema = z.strictObject({
  port: portSchema.optional(),
  herdr: z
    .strictObject({ enabled: z.boolean().optional(), client: herdrClientSchema.optional() })
    .optional(),
  launchers: z.array(launcherSchema).optional(),
  projectDefaults: projectDefaultsPatchSchema.optional(),
  /** Per process: its new agent values, or null to remove them. */
  agents: agentsPatchSchema.optional(),
});
export type SettingsPatch = z.infer<typeof settingsPatchSchema>;

/** `run/daemon.json`. */
export const daemonInfoSchema = z.strictObject({
  pid: z.int().positive(),
  port: portSchema,
  url: z.string(),
  version: z.string(),
  startedAt: z.string(),
});
export type DaemonInfo = z.infer<typeof daemonInfoSchema>;

/** `GET /api/health`. */
export const healthSchema = z.strictObject({
  ok: z.literal(true),
  version: z.string(),
  pid: z.int().positive(),
});
export type Health = z.infer<typeof healthSchema>;
