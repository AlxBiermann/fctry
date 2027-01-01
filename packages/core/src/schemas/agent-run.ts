import { z } from "zod";
import { sessionRoleSchema } from "../enums.ts";
import { pluginIdSchema, projectIdSchema, taskIdSchema } from "../ids.ts";
import { nonBlankSchema, timestampSchema } from "./common.ts";

/** Preserve historical IDs for the two shipped providers. Other IDs cannot shadow a built-in. */
export const agentRuntimeIdSchema = z.union([
  z.enum(["herdr", "acp", "pi", "t3"]),
  z.templateLiteral(["plugin/", z.string()]).refine((value) => {
    const id = value.slice("plugin/".length);
    return pluginIdSchema.safeParse(id).success && id !== "herdr" && id !== "t3";
  }, "expected plugin/<plugin-id>"),
]);
export type AgentRuntimeId = z.infer<typeof agentRuntimeIdSchema>;

/** What a person saw at confirmation time. A stale action cannot pick a different provider. */
export const agentDestinationSchema = z.strictObject({
  role: sessionRoleSchema,
  runtime: agentRuntimeIdSchema,
});

export function pluginRuntimeId(pluginId: string): AgentRuntimeId {
  return pluginId === "herdr" || pluginId === "t3" ? pluginId : `plugin/${pluginId}`;
}

export function runtimePluginId(id: AgentRuntimeId): string | null {
  if (id === "acp" || id === "pi") return null;
  return id === "herdr" || id === "t3" ? id : id.slice("plugin/".length);
}

/** T3 questions are requests for user input. Permission prompts stay in T3 Code. */
export const t3QuestionSchema = z.object({
  id: nonBlankSchema,
  header: z.string(),
  question: z.string(),
  options: z.array(
    z.object({
      label: z.string(),
      description: z.string(),
      value: z.string().optional(),
      preview: z.string().optional(),
    }),
  ),
  multiSelect: z.boolean().optional(),
  allowCustomAnswer: z.boolean().optional(),
  minSelections: z.int().positive().optional(),
  required: z.boolean().optional(),
  initialAnswer: z.string().optional(),
});
export type T3Question = z.infer<typeof t3QuestionSchema>;

export const t3ModelSelectionSchema = z.strictObject({
  instanceId: nonBlankSchema,
  model: nonBlankSchema,
});

/** Enough to reconnect to this exact conversation without replaying its prompt. No credentials. */
export const t3RunSchema = z.strictObject({
  endpoint: z.string().optional(),
  modelSelection: t3ModelSelectionSchema.optional(),
  threadId: nonBlankSchema,
  projectId: nonBlankSchema,
  runId: nonBlankSchema.nullable(),
  afterPosition: z.int().nonnegative().optional(),
  link: z.string().optional(),
  question: z
    .strictObject({
      requestId: nonBlankSchema,
      questions: z.array(t3QuestionSchema).min(1),
    })
    .optional(),
  approval: z.boolean().optional(),
});
export type T3Run = z.infer<typeof t3RunSchema>;

export const runtimeCapabilitiesSchema = z.strictObject({
  /** Whether a new process can load this provider's existing conversation. */
  resume: z.boolean(),
  streaming: z.boolean(),
  steering: z.boolean(),
  followUp: z.boolean(),
  approvals: z.boolean(),
  terminalAttach: z.boolean(),
  interrupt: z.boolean(),
  stop: z.boolean(),
});
export type RuntimeCapabilities = z.infer<typeof runtimeCapabilitiesSchema>;

export const agentPermissionSchema = z.strictObject({
  requestId: nonBlankSchema,
  title: z.string(),
  options: z.array(z.strictObject({ id: nonBlankSchema, name: z.string(), kind: z.string() })),
});
export type AgentPermission = z.infer<typeof agentPermissionSchema>;

/** A runtime run is not a task session. An idle process can still take another prompt. */
export const agentRunSchema = z.strictObject({
  id: nonBlankSchema,
  taskId: taskIdSchema,
  projectId: projectIdSchema,
  title: z.string(),
  role: sessionRoleSchema,
  runtime: agentRuntimeIdSchema,
  harness: z.string(),
  /** Launch settings, not evidence that the provider applied them. Unknown for adopted terminals. */
  launch: z
    .strictObject({
      stage: nonBlankSchema,
      model: nonBlankSchema.optional(),
      effort: nonBlankSchema.optional(),
    })
    .nullable(),
  /** Last values reported by the runtime itself. */
  model: nonBlankSchema.nullable(),
  effort: nonBlankSchema.nullable(),
  cwd: z.string(),
  factorySessionId: z.string().nullable(),
  externalSessionId: z.string().nullable(),
  t3: t3RunSchema.nullish(),
  state: z.enum([
    "starting",
    "working",
    "idle",
    "blocked",
    "pausing",
    "paused",
    "stopped",
    "failed",
    "unknown",
  ]),
  startedAt: timestampSchema,
  /** A launch attempt is not a conversation until a runtime has actually attached. */
  attachedAt: timestampSchema.nullable(),
  lastSeenAt: timestampSchema,
  endedAt: timestampSchema.nullable(),
  error: z.string().nullable(),
  permissions: z.array(agentPermissionSchema),
  capabilities: runtimeCapabilitiesSchema,
});
export type AgentRun = z.infer<typeof agentRunSchema>;
export type AgentRunState = AgentRun["state"];

export const agentLogSchema = z.strictObject({
  at: timestampSchema,
  kind: z.enum(["message", "tool", "prompt", "error", "status"]),
  text: z.string(),
});
export type AgentLog = z.infer<typeof agentLogSchema>;
