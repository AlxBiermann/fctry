import { z } from "zod";
import { SESSION_ROLES, sessionRoleSchema, stageDriverSchema, type SessionRole } from "../enums.ts";
import { pluginIdSchema, pluginRefSchema, projectIdSchema, slugSchema } from "../ids.ts";
import { agentRuntimeIdSchema, t3ModelSelectionSchema } from "./agent-run.ts";
import { commandTextSchema, harnessSchema, nonBlankSchema } from "./common.ts";

/** The program of a harness, which keys a model hint: `claude`, `codex`. */
export const harnessProgramSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._+-]*$/, "must be a program name like claude or codex");

/** The model and effort a stage asks an agent of one harness to work it on. */
export const modelHintSchema = z
  .strictObject({ model: nonBlankSchema.optional(), effort: nonBlankSchema.optional() })
  .refine((hint) => hint.model !== undefined || hint.effort !== undefined, {
    error: "needs a model or an effort",
  });
export type ModelHint = z.infer<typeof modelHintSchema>;

/** A stage's model hints, keyed by harness program. */
export const stageHintsSchema = z.record(harnessProgramSchema, modelHintSchema);
export type StageHints = z.infer<typeof stageHintsSchema>;

/** The command a headless runtime starts when its choice names none. */
export const DEFAULT_RUNTIME_COMMANDS = {
  acp: "claude-agent-acp",
  pi: "pi --mode rpc",
} as const;

const fieldKey = z
  .string()
  .regex(/^[a-z][A-Za-z0-9]{0,63}$/, "expected a camelCase key")
  .refine(
    (value) => !Object.hasOwn(Object.prototype, value) && value !== "prototype",
    "reserved key",
  );

/** Configuration visible to a human assigning a role. Secrets belong in plugin settings. */
const runtimeFieldsSchema = z
  .array(
    z.strictObject({
      key: fieldKey,
      label: nonBlankSchema,
      help: nonBlankSchema.optional(),
      required: z.boolean().optional(),
      placeholder: nonBlankSchema.optional(),
    }),
  )
  .max(32)
  .refine(
    (fields) => new Set(fields.map((field) => field.key)).size === fields.length,
    "each field needs a unique key",
  );

export const runtimeContributionSchema = z.strictObject({
  fields: runtimeFieldsSchema.optional(),
});

export const agentRuntimeInfoSchema = z.strictObject({
  id: agentRuntimeIdSchema,
  pluginId: pluginIdSchema,
  name: nonBlankSchema,
  description: z.string().nullable(),
  enabled: z.boolean(),
  fields: runtimeFieldsSchema,
});
export type AgentRuntimeInfo = z.infer<typeof agentRuntimeInfoSchema>;

/**
 * Where a role's agent runs: in herdr, which starts the role's harness in a terminal, or headless
 * as an ACP agent or Pi in RPC mode, started with `command` (quoted as in a shell) or the
 * runtime's default command. T3 Code starts a supervised thread using the project's default
 * provider and model or an explicit selection.
 */
export const runtimeChoiceSchema = z
  .strictObject({
    kind: agentRuntimeIdSchema,
    command: harnessSchema.optional(),
    modelSelection: t3ModelSelectionSchema.optional(),
    options: z.record(fieldKey, commandTextSchema.max(2000)).optional(),
  })
  .refine((choice) => choice.kind.startsWith("plugin/") || choice.options === undefined, {
    error: "only plugin runtimes accept role options",
    path: ["options"],
  })
  .refine((choice) => !choice.kind.startsWith("plugin/") || choice.command === undefined, {
    error: "the plugin configures its own command",
    path: ["command"],
  })
  .refine((choice) => choice.kind === "t3" || choice.modelSelection === undefined, {
    error: "only T3 Code accepts a provider and model here",
    path: ["modelSelection"],
  })
  .refine((choice) => choice.kind !== "t3" || choice.command === undefined, {
    error: "T3 Code connects over MCP and does not run a shell command",
    path: ["command"],
  })
  .refine((choice) => choice.kind !== "herdr" || choice.command === undefined, {
    error: "herdr starts the role's harness; give the command as the harness",
    path: ["command"],
  });
export type RuntimeChoice = z.infer<typeof runtimeChoiceSchema>;

/** Preferences for how to work within the task's scope, shared by all roles of a process. */
export const MAX_AGENT_GUIDANCE = 1_000;
export const agentGuidanceSchema = commandTextSchema.max(MAX_AGENT_GUIDANCE);

/**
 * The agents of one process. Each role has a harness and runtime. All roles receive the process's
 * working preferences and their stage's model hints in the brief.
 */
export const processAgentsSchema = z.strictObject({
  guidance: agentGuidanceSchema.optional(),
  harness: z.partialRecord(sessionRoleSchema, harnessSchema).optional(),
  runtime: z.partialRecord(sessionRoleSchema, runtimeChoiceSchema).optional(),
  stages: z.record(slugSchema, stageHintsSchema).optional(),
});
export type ProcessAgents = z.infer<typeof processAgentsSchema>;

/** `config.agents` and a project's `settings.agents`, keyed by process (`core/build`). */
export const agentsSchema = z.record(pluginRefSchema, processAgentsSchema);
export type Agents = z.infer<typeof agentsSchema>;

/** A change of `agents`: a process's new entry, or null to remove it. */
export const agentsPatchSchema = z.record(pluginRefSchema, processAgentsSchema.nullable());
export type AgentsPatch = z.infer<typeof agentsPatchSchema>;

/** The set roles of a role map. */
function byRole<T>(
  map: Partial<Record<SessionRole, T>> | undefined,
): Partial<Record<SessionRole, T>> {
  return Object.fromEntries(
    SESSION_ROLES.flatMap((role) => {
      const value = map?.[role];
      return value === undefined ? [] : [[role, value]];
    }),
  );
}

/** The entry without empty maps; null when nothing is left. */
function compact(entry: ProcessAgents): ProcessAgents | null {
  const harness = byRole(entry.harness);
  const runtime = byRole(entry.runtime);
  const stages = Object.fromEntries(
    Object.entries(entry.stages ?? {}).filter(([, hints]) => Object.keys(hints).length > 0),
  );
  const result: ProcessAgents = {};
  const guidance = entry.guidance?.trim();
  if (guidance) result.guidance = guidance;
  if (Object.keys(harness).length > 0) result.harness = harness;
  if (Object.keys(runtime).length > 0) result.runtime = runtime;
  if (Object.keys(stages).length > 0) result.stages = stages;
  return Object.keys(result).length === 0 ? null : result;
}

/** `current` with each process of `patch` replaced, or removed when null or empty. */
export function applyAgentsPatch(current: Agents, patch: AgentsPatch): Agents {
  const next = new Map(Object.entries(current));
  for (const [process, entry] of Object.entries(patch)) {
    const kept = entry === null ? null : compact(entry);
    if (kept === null) next.delete(process);
    else next.set(process, kept);
  }
  return Object.fromEntries(next);
}

/**
 * What applies to a process: the project's values over those for all projects. A role's runtime
 * choice is taken whole from one scope; a role without one runs by {@link runtimeFor}'s default.
 */
export interface ResolvedAgents {
  guidance?: string;
  harness: Partial<Record<SessionRole, string>>;
  runtime: Partial<Record<SessionRole, RuntimeChoice>>;
  stages: Record<string, StageHints>;
}

export function resolveAgents(
  defaults: Agents,
  overrides: Agents,
  processRef: string,
): ResolvedAgents {
  const base = defaults[processRef] ?? {};
  const own = overrides[processRef] ?? {};
  const guidance = own.guidance ?? base.guidance;
  const stages: Record<string, StageHints> = { ...base.stages };
  for (const [stage, hints] of Object.entries(own.stages ?? {})) {
    stages[stage] = { ...stages[stage], ...hints };
  }
  return {
    ...(guidance === undefined ? {} : { guidance }),
    harness: { ...base.harness, ...own.harness },
    runtime: { ...base.runtime, ...own.runtime },
    stages,
  };
}

/**
 * The role's own choice takes precedence over any default, even when its plugin is disabled.
 * Without a catalog use the legacy herdr switch for older clients and config-only callers.
 */
export function runtimeFor(
  resolved: ResolvedAgents,
  role: SessionRole,
  herdrEnabled: boolean,
  runtimes?: readonly AgentRuntimeInfo[],
): RuntimeChoice | null {
  const choice: RuntimeChoice | undefined =
    resolved.runtime[role] ?? (herdrEnabled ? { kind: "herdr" } : undefined);
  if (!choice) return null;
  if (choice.kind === "acp" || choice.kind === "pi") return choice;
  if (!runtimes) return choice.kind === "herdr" && !herdrEnabled ? null : choice;
  return runtimes.some((entry) => entry.id === choice.kind && entry.enabled) ? choice : null;
}

/**
 * The command line a headless runtime starts: the choice's command, else the runtime's default.
 * null for herdr, which starts the role's harness.
 */
export function runtimeCommand(choice: RuntimeChoice): string | null {
  if (choice.kind !== "acp" && choice.kind !== "pi") return null;
  return choice.command ?? DEFAULT_RUNTIME_COMMANDS[choice.kind];
}

/** `settings.agents`: the processes of a scope with the agent values for it. */
export const agentsViewSchema = z.strictObject({
  /** Loaded and available-but-inactive runtime plugins for this scope. */
  runtimes: z.array(agentRuntimeInfoSchema).optional(),
  /** The project whose values `overrides` holds; null for the values for all projects. */
  project: z
    .strictObject({ id: projectIdSchema, name: z.string(), harness: z.string() })
    .nullable(),
  processes: z.array(
    z.strictObject({
      ref: z.string(),
      title: z.string(),
      kind: z.string(),
      stages: z.array(
        z.strictObject({
          id: z.string(),
          title: z.string(),
          /** null for a terminal stage. */
          driver: stageDriverSchema.nullable(),
          /** The role of an agent stage; null for the others. */
          role: sessionRoleSchema.nullable(),
          skill: z.string().nullable(),
        }),
      ),
    }),
  ),
  /** `config.agents`. */
  defaults: agentsSchema,
  /** The project's `settings.agents`; null without a project. */
  overrides: agentsSchema.nullable(),
});
export type AgentsView = z.infer<typeof agentsViewSchema>;
