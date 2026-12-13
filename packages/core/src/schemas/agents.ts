import { z } from "zod";
import { SESSION_ROLES, sessionRoleSchema, stageDriverSchema, type SessionRole } from "../enums.ts";
import { pluginRefSchema, projectIdSchema, slugSchema } from "../ids.ts";
import { agentRuntimeIdSchema, type AgentRuntimeId } from "./agent-run.ts";
import { harnessSchema, nonBlankSchema } from "./common.ts";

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
} as const satisfies Record<Exclude<AgentRuntimeId, "herdr">, string>;

/**
 * Where a role's agent runs: in herdr, which starts the role's harness in a terminal, or headless
 * as an ACP agent or Pi in RPC mode, started with `command` (quoted as in a shell) or the
 * runtime's default command.
 */
export const runtimeChoiceSchema = z
  .strictObject({ kind: agentRuntimeIdSchema, command: harnessSchema.optional() })
  .refine((choice) => choice.kind !== "herdr" || choice.command === undefined, {
    error: "herdr starts the role's harness; give the command as the harness",
    path: ["command"],
  });
export type RuntimeChoice = z.infer<typeof runtimeChoiceSchema>;

/**
 * The agents of one process: the harness fctry starts each role's agent with, where it runs, and
 * the model hints of its stages, which reach the agent in its brief.
 */
export const processAgentsSchema = z.strictObject({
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
  const stages: Record<string, StageHints> = { ...base.stages };
  for (const [stage, hints] of Object.entries(own.stages ?? {})) {
    stages[stage] = { ...stages[stage], ...hints };
  }
  return {
    harness: { ...base.harness, ...own.harness },
    runtime: { ...base.runtime, ...own.runtime },
    stages,
  };
}

/**
 * Where a role's agent runs: its resolved choice, else herdr while herdr is enabled; null when
 * nothing runs it (no choice, or herdr chosen while it is disabled) and the launch prompt is
 * copied for a human to paste.
 */
export function runtimeFor(
  resolved: ResolvedAgents,
  role: SessionRole,
  herdrEnabled: boolean,
): RuntimeChoice | null {
  const choice: RuntimeChoice = resolved.runtime[role] ?? { kind: "herdr" };
  return choice.kind === "herdr" && !herdrEnabled ? null : choice;
}

/**
 * The command line a headless runtime starts: the choice's command, else the runtime's default.
 * null for herdr, which starts the role's harness.
 */
export function runtimeCommand(choice: RuntimeChoice): string | null {
  if (choice.kind === "herdr") return null;
  return choice.command ?? DEFAULT_RUNTIME_COMMANDS[choice.kind];
}

/** `settings.agents`: the processes of a scope with the agent values for it. */
export const agentsViewSchema = z.strictObject({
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
