import { z } from "zod";
import { sessionRoleSchema } from "../enums.ts";
import { projectIdSchema, taskIdSchema } from "../ids.ts";
import { nonBlankSchema, timestampSchema } from "./common.ts";

export const agentRuntimeIdSchema = z.enum(["herdr", "acp", "pi"]);
export type AgentRuntimeId = z.infer<typeof agentRuntimeIdSchema>;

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
