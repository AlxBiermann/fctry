import { z } from "zod";
import type { TaskStatus } from "../enums.ts";
import { projectIdSchema } from "../ids.ts";
import { nonBlankSchema, nonNegativeIntSchema, positiveIntSchema, timestampSchema } from "./common.ts";
import { agentsPatchSchema, agentsSchema } from "./agents.ts";
import { gateConfigSchema } from "./gate.ts";

/** `projects.settings_json`; missing keys take their defaults. */
export const projectSettingsSchema = z.strictObject({
  worktrees: z.boolean().default(true),
  /** When absent, follow the global review limit. */
  reviewRounds: positiveIntSchema.optional(),
  autoLaunch: z
    .strictObject({
      reviewer: z.boolean().default(true),
      worker: z.boolean().default(false),
    })
    .prefault({}),
  /** The project's agent values, over those of `config.agents`. */
  agents: agentsSchema.default({}),
  /** A gate private to this project in the user's fctry home. */
  gate: gateConfigSchema.optional(),
});
export type ProjectSettings = z.infer<typeof projectSettingsSchema>;

/** A partial settings update (`project.update`). */
export const projectSettingsPatchSchema = z.strictObject({
  worktrees: z.boolean().optional(),
  reviewRounds: positiveIntSchema.nullable().optional(),
  autoLaunch: z
    .strictObject({ reviewer: z.boolean().optional(), worker: z.boolean().optional() })
    .optional(),
  agents: agentsPatchSchema.optional(),
  /** null switches back to the main checkout. */
  gate: gateConfigSchema.nullable().optional(),
});
export type ProjectSettingsPatch = z.infer<typeof projectSettingsPatchSchema>;

/** A row of `projects`. */
export const projectSchema = z.strictObject({
  id: projectIdSchema,
  name: nonBlankSchema,
  repoPath: nonBlankSchema,
  defaultBranch: nonBlankSchema,
  harness: nonBlankSchema,
  settings: projectSettingsSchema,
  createdAt: timestampSchema,
});
export type Project = z.infer<typeof projectSchema>;

/** Task counts per status. */
export const statusCountsSchema = z.strictObject({
  active: nonNegativeIntSchema,
  paused: nonNegativeIntSchema,
  needs_human: nonNegativeIntSchema,
  done: nonNegativeIntSchema,
  cancelled: nonNegativeIntSchema,
});
export type StatusCounts = Record<TaskStatus, number>;

/** A project with its task counts (`project.list`, the Projects page). */
export const projectSummarySchema = projectSchema.extend({ taskCounts: statusCountsSchema });
export type ProjectSummary = z.infer<typeof projectSummarySchema>;
