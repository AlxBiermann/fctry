import {
  FctryError,
  type AgentHandle,
  type CommandOutput,
  type Emit,
  type PluginAgentProvider,
  type PluginAgentStart,
  type PluginServerApi,
  type T3Run,
} from "@fctry/core";
import { T3Access } from "./connection.ts";
import { t3Runtime } from "./t3.ts";

type PromptContext = Pick<
  PluginAgentStart,
  "prompt" | "taskId" | "projectId" | "cwd" | "home" | "cli"
>;

/** T3 runs outside the daemon process tree and cannot inherit its environment. */
function formatPrompt({ prompt, taskId, projectId, cwd, home, cli }: PromptContext) {
  const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
  const command = cli.length ? cli.map(quote).join(" ") : "fctry";
  return [
    `Work on fctry task ${taskId} in project ${projectId}. Use only the assigned workspace ${JSON.stringify(cwd)}.`,
    `Use this exact prefix for every fctry CLI call: FCTRY_HOME=${quote(home)} FCTRY_ACTOR=agent FCTRY_TASK=${taskId} ${command}`,
    "Use fctry MCP only if connected to this same home.",
    "Verify the task, project and workspace before changing anything. If fctry is unavailable or they differ, ask the operator for help.",
    prompt,
  ].join("\n");
}

/** The shipped connector also serves the human-only t3.* commands and can reattach to a thread. */
export interface T3Provider extends PluginAgentProvider {
  status(): CommandOutput<"t3.status">;
  connect(endpoint: string): Promise<CommandOutput<"t3.connect">>;
  disconnect(): Promise<CommandOutput<"t3.disconnect">>;
  check(): Promise<CommandOutput<"t3.check">>;
  endpoint(): string;
  formatPrompt(input: PromptContext): string;
  recover(input: PluginAgentStart, binding: T3Run, emit: Emit): Promise<AgentHandle>;
}

export default function register(api: PluginServerApi) {
  const access = new T3Access(api);
  api.onUnload(() => {
    access.close();
  });
  const provider: T3Provider = {
    status: () => access.status(),
    connect: (endpoint) => access.connect(endpoint),
    disconnect: () => access.disconnect(),
    check: () => access.check(),
    endpoint: () => access.endpoint(),
    formatPrompt,
    async start(input, emit) {
      const { endpoint, instanceId, model } = input.options;
      if (!endpoint || endpoint !== access.endpoint())
        throw new FctryError("conflict", "The T3 Code connection changed during launch.");
      if (Boolean(instanceId) !== Boolean(model))
        throw new FctryError("invalid_input", "Choose both a T3 Code provider and model.");
      const selection = instanceId && model ? { modelSelection: { instanceId, model } } : {};
      return t3Runtime({
        repoPath: input.repoPath,
        client: access.client(endpoint),
        ...selection,
      }).start(input, (event) => {
        emit(
          event.type === "t3"
            ? { type: "t3", value: { ...event.value, endpoint, ...selection } }
            : event,
        );
      });
    },
    async recover(input, binding, emit) {
      if (!binding.endpoint)
        throw new FctryError("conflict", "No T3 Code server was recorded for this thread.");
      // Reconnect only to the original binding. Current role defaults may have changed.
      return t3Runtime({
        repoPath: input.repoPath,
        client: access.client(binding.endpoint),
        recover: binding,
        ...(binding.modelSelection && { modelSelection: binding.modelSelection }),
      }).start(input, emit);
    },
  };
  api.agents.register(provider);
}
