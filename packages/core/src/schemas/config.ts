import { z } from "zod";
import { DEFAULT_HARNESS, DEFAULT_PORT, herdrClientSchema } from "../enums.ts";
import { agentsPatchSchema, agentsSchema } from "./agents.ts";
import { harnessSchema, positiveIntSchema } from "./common.ts";
import { launcherSchema } from "./plugin.ts";
import { projectSettingsPatchSchema, projectSettingsSchema } from "./project.ts";
import type { Launcher } from "./plugin.ts";

/** The launchers `config.json` holds until a human edits them. */
export const DEFAULT_LAUNCHERS: readonly Launcher[] = [
  { id: "start", title: "Start", prompt: "/fctry:start {task.id}" },
  { id: "continue", title: "Continue", prompt: "/fctry:continue {task.id}" },
  { id: "review", title: "Review", prompt: "/fctry:start {task.id} reviewer" },
];

/** Append after template expansion. The label also keeps a leading "reviewer" out of the role slot. */
export function withSteering(prompt: string, steering?: string): string {
  const text = steering?.trim();
  return text ? `${prompt}\n\nUser instructions:\n${text}` : prompt;
}

export const portSchema = z.int().min(1).max(65_535);

/** Includes the initial review, before any fixes. */
export const DEFAULT_REVIEW_ROUNDS = 2;

/** The most agents `config.scheduler.maxConcurrentAgents` allows. */
export const MAX_CONCURRENT_AGENTS = 50;
/** The most retries `config.scheduler.maxRetries` allows. */
export const MAX_AGENT_RETRIES = 5;

/** `config.scheduler` until a human edits it. */
export const SCHEDULER_DEFAULTS = {
  maxConcurrentAgents: 5,
  maxRetries: 0,
  autoLaunch: false,
} as const;

const maxConcurrentAgentsSchema = z
  .int("must be a whole number")
  .min(1, "must be at least 1")
  .max(MAX_CONCURRENT_AGENTS, `must be at most ${String(MAX_CONCURRENT_AGENTS)}`);
const maxRetriesSchema = z
  .int("must be a whole number")
  .min(0, "must not be negative")
  .max(MAX_AGENT_RETRIES, `must be at most ${String(MAX_AGENT_RETRIES)}`);

/**
 * `config.scheduler`, for all projects: how many agents may have an active turn at once
 * (starting, working, waiting for a permission or pausing; idle ones take no slot), how often a
 * failed automatic launch is retried (interrupted work is not replayed), and whether new ready
 * tasks with a valid spec get an agent without a human starting one. The project's `autoLaunch`
 * stage policies stay as they are.
 */
export const schedulerSchema = z.strictObject({
  maxConcurrentAgents: maxConcurrentAgentsSchema.default(SCHEDULER_DEFAULTS.maxConcurrentAgents),
  maxRetries: maxRetriesSchema.default(SCHEDULER_DEFAULTS.maxRetries),
  autoLaunch: z.boolean().default(SCHEDULER_DEFAULTS.autoLaunch),
});
export type Scheduler = z.infer<typeof schedulerSchema>;

export const schedulerPatchSchema = z.strictObject({
  maxConcurrentAgents: maxConcurrentAgentsSchema.optional(),
  maxRetries: maxRetriesSchema.optional(),
  autoLaunch: z.boolean().optional(),
});
export type SchedulerPatch = z.infer<typeof schedulerPatchSchema>;

/**
 * `config.projectDefaults`: what `project.add` gives a new project, its harness and settings.
 * Agent values for all projects live in `config.agents` and apply to every project at once.
 */
export const projectDefaultsSchema = projectSettingsSchema
  .pick({ worktrees: true, autoLaunch: true })
  .extend({ harness: harnessSchema.default(DEFAULT_HARNESS) });
export type ProjectDefaults = z.infer<typeof projectDefaultsSchema>;

export const projectDefaultsPatchSchema = projectSettingsPatchSchema
  .pick({ worktrees: true, autoLaunch: true })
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
  reviewRounds: positiveIntSchema.default(DEFAULT_REVIEW_ROUNDS),
  /** Agent values for all projects; a project's `settings.agents` wins over them. */
  agents: agentsSchema.default({}),
  /** Limits of the agents fctry runs itself, for all projects. */
  scheduler: schedulerSchema.prefault({}),
  /** Whether the daemon asks the npm registry (at most once a day) for a newer fctry release. */
  updateCheck: z.boolean().default(true),
});
export type Config = z.infer<typeof configSchema>;

/** `settings.get`: the config plus what the CLI and the stdio MCP server need to know. */
export const settingsViewSchema = z.strictObject({
  config: configSchema,
  home: z.string(),
  version: z.string(),
  /** `<home>/run/skills`: the materialised skills of every enabled plugin. */
  skillsRoot: z.string(),
  /** The directory holding the eight entry skills (`<skillsRoot>/core`). */
  entrySkillsDir: z.string(),
  /** Whether the terminal plugin is loaded. The separate default applies only to unset roles. */
  herdrPlugin: z.boolean().optional(),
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
  port: portSchema.optional().describe("The daemon's port from the next start, 1 to 65535"),
  herdr: z
    .strictObject({ enabled: z.boolean().optional(), client: herdrClientSchema.optional() })
    .optional()
    .describe(
      "herdr settings as a JSON object: enabled (true or false), client (herdr or herdr-app)",
    ),
  launchers: z
    .array(launcherSchema)
    .optional()
    .describe("Every launcher, each a JSON object with id, title, prompt and optionally harness"),
  projectDefaults: projectDefaultsPatchSchema
    .optional()
    .describe("What new projects get, as a JSON object (harness, worktrees, autoLaunch)"),
  reviewRounds: positiveIntSchema
    .optional()
    .describe("Maximum review rounds including the initial review, at least 1"),
  /** Per process: its new agent values, or null to remove them. */
  agents: agentsPatchSchema
    .optional()
    .describe("Agent values per process ref as a JSON object; null for a process removes them"),
  scheduler: schedulerPatchSchema
    .optional()
    .describe(
      `Agent limits as a JSON object: maxConcurrentAgents (1 to ${String(MAX_CONCURRENT_AGENTS)}), maxRetries (0 to ${String(MAX_AGENT_RETRIES)}), autoLaunch (true or false)`,
    ),
  updateCheck: z
    .boolean()
    .optional()
    .describe("Whether the daemon asks the npm registry once a day for a newer fctry release"),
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
  /**
   * The daemon's home directory; the CLI talks only to the daemon of its own home. Optional so
   * the CLI still recognises (and can stop) a daemon of a release before it was reported.
   */
  home: z.string().optional(),
});
export type Health = z.infer<typeof healthSchema>;
