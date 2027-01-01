import {
  FctryError,
  agentPermissionSchema,
  errorBodySchema,
  nonBlankSchema,
  runtimeCapabilitiesSchema,
  runtimePluginId,
  type AgentHandle,
  type AgentRegistration,
  type AgentRuntimeId,
  type Emit,
  type PluginAgentContext,
  type RuntimeChoice,
} from "@fctry/core";
import { z } from "zod";
import type { T3Provider } from "../../../../../plugins/t3/plugin.ts";
import type { Engine } from "../../types.ts";
import { hostOf } from "../plugins/index.ts";

/** Bundled servers have their own copy of core, so instanceof alone does not cross the boundary. */
export function providerError(error: unknown): Error {
  if (error instanceof FctryError) return error;
  if (error instanceof Error && error.name === "FctryError") {
    const { code, reasons } = error as Error & { code?: unknown; reasons?: unknown };
    const body = errorBodySchema.safeParse({ code, reasons, message: error.message });
    if (body.success) return new FctryError(body.data.code, body.data.message, body.data.reasons);
  }
  return error instanceof Error ? error : new Error("The agent plugin failed.");
}

export function t3Provider(engine: Engine): T3Provider | null {
  return hostOf(engine).agentProvider("t3", "") as T3Provider | null;
}

export async function callT3<T>(
  engine: Engine,
  call: (provider: T3Provider) => T | Promise<T>,
): Promise<T> {
  const provider = t3Provider(engine);
  if (!provider) throw new FctryError("conflict", "Enable the T3 Code plugin in Plugins.");
  try {
    return await call(provider);
  } catch (error) {
    throw providerError(error);
  }
}

/** Validate again at launch: an approved update can change a plugin's option schema. */
export function pluginOptions(engine: Engine, projectId: string, choice: RuntimeChoice) {
  const pluginId = runtimePluginId(choice.kind);
  if (!pluginId || !hostOf(engine).agentProvider(choice.kind, projectId))
    throw new FctryError(
      "conflict",
      `Enable the ${pluginId ?? choice.kind} plugin for this project in Plugins.`,
    );
  const fields = hostOf(engine).loadedManifest(pluginId)?.agentRuntime?.fields ?? [];
  const values = choice.options ?? {};
  for (const key of Object.keys(values)) {
    if (!fields.some((field) => field.key === key))
      throw new FctryError("invalid_input", `Unknown role option ${key} for ${pluginId}.`);
  }
  const options: Record<string, string> = {};
  for (const field of fields) {
    const value = values[field.key]?.trim();
    if (field.required && !value)
      throw new FctryError(
        "invalid_input",
        `Enter ${field.label} for ${pluginId} in Settings → Agents.`,
      );
    if (value) options[field.key] = value;
  }
  return Object.freeze(options);
}

const adapterSchema = z.strictObject({
  kind: z.enum(["pi", "acp"]),
  command: z
    .tuple([nonBlankSchema], z.string())
    .refine((args) => args.every((value) => !value.includes("\0"))),
});

/** A preset returns argv. Only the existing ACP or Pi implementations start a child process. */
export function configureAdapter(registration: AgentRegistration, context: PluginAgentContext) {
  if ("start" in registration) return null;
  let result;
  try {
    result = adapterSchema.safeParse(registration.configure(context));
  } catch (error) {
    throw providerError(error);
  }
  if (!result.success)
    throw new FctryError(
      "plugin_error",
      "An agent preset must return an ACP or Pi command as a non-empty argument array.",
    );
  return result.data;
}

const providerEvent = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("log"),
    kind: z.enum(["message", "tool", "error", "status"]),
    text: z.string(),
  }),
  z.strictObject({
    type: z.literal("state"),
    state: z.enum(["working", "idle", "blocked", "unknown"]),
  }),
  z.strictObject({
    type: z.literal("model"),
    model: z.string().optional(),
    effort: z.string().optional(),
  }),
  z.strictObject({ type: z.literal("permission"), permission: agentPermissionSchema }),
  z.strictObject({ type: z.literal("resolved"), requestId: nonBlankSchema }),
  z.strictObject({ type: z.literal("exit"), error: z.string().nullable() }),
]);

/** Untyped JavaScript providers cannot write arbitrary run states or impersonate T3 requests. */
export function pluginEvents(runtime: AgentRuntimeId, receive: Emit): Emit {
  if (!runtime.startsWith("plugin/")) return receive;
  return (event) => {
    const parsed = providerEvent.safeParse(event);
    if (!parsed.success) {
      // A transport can emit from a timer or a stream, outside the start command's try/catch.
      receive({ type: "log", kind: "error", text: "Ignored an invalid agent runtime event." });
      return;
    }
    receive(parsed.data);
  };
}

export function checkHandle(handle: AgentHandle | null | undefined) {
  const caps = runtimeCapabilitiesSchema.safeParse(handle?.capabilities);
  if (
    !handle ||
    !caps.success ||
    !caps.data.stop ||
    caps.data.terminalAttach ||
    handle.terminal !== undefined ||
    (handle.sessionId !== null && !nonBlankSchema.safeParse(handle.sessionId).success) ||
    typeof handle.stop !== "function" ||
    typeof handle.prompt !== "function" ||
    (caps.data.interrupt && typeof handle.interrupt !== "function") ||
    (caps.data.steering && typeof handle.steer !== "function") ||
    (caps.data.followUp && typeof handle.followUp !== "function") ||
    (caps.data.approvals && typeof handle.respond !== "function")
  )
    throw new FctryError(
      "plugin_error",
      "The agent handle must support stop, prompt and all declared capabilities.",
    );
}

/** Unchecked JavaScript providers can return a partial handle or no handle at all. */
export async function discardHandle(
  handle: Partial<AgentHandle> | null | undefined,
  shuttingDown: boolean,
  adopted: boolean,
) {
  if (shuttingDown && typeof handle?.disconnect === "function") await handle.disconnect();
  else if (!adopted && typeof handle?.stop === "function") await handle.stop();
}
