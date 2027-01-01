import { FctryError } from "@fctry/core";
import type {
  AgentHandle,
  HerdrClientId,
  PluginAgentProvider,
  PluginServerApi,
  RuntimeCapabilities,
} from "@fctry/core";
import { appClient } from "./app.ts";
import type { HerdrClient, LiveAgent } from "./client.ts";
import { checkStart } from "./connector.ts";
import { tuiClient } from "./tui.ts";

export type { ActionRun, HerdrActionResult, HerdrClient, LiveAgent } from "./client.ts";

/** Terminal operations that the existing focus, actions and recovery commands also use. */
export interface HerdrProvider extends PluginAgentProvider {
  client(id: HerdrClientId): HerdrClient;
  terminalHandle(client: HerdrClient, name: string, terminal: LiveAgent): AgentHandle;
}

const capabilities: RuntimeCapabilities = {
  resume: false,
  streaming: false,
  steering: false,
  followUp: false,
  approvals: false,
  terminalAttach: true,
  interrupt: true,
  stop: true,
};

/** A name can be reused after a terminal exits. Never steer or close its replacement. */
function terminalHandle(client: HerdrClient, name: string, terminal: LiveAgent): AgentHandle {
  async function check() {
    if ((await client.agent(name))?.pane !== terminal.pane) {
      throw new FctryError("conflict", `The original terminal of ${name} is no longer live.`);
    }
  }
  return {
    capabilities,
    terminal,
    sessionId: terminal.pane,
    async prompt(message) {
      await check();
      await client.prompt(name, message);
    },
    async interrupt() {
      await check();
      await client.interrupt(name, terminal.pane);
    },
    async stop() {
      await check();
      await client.stop(terminal.pane);
    },
  };
}

export default function register(api: PluginServerApi) {
  const provider: HerdrProvider = {
    client(id) {
      return id === "herdr-app" ? appClient : tuiClient;
    },
    terminalHandle,
    async start(input) {
      const { client: id } = input.options;
      if (id !== "herdr" && id !== "herdr-app")
        throw new FctryError("invalid_input", "Select herdr or herdr-app as the terminal client.");
      const client = provider.client(id);
      const live = input.terminal;
      if (!live) return terminalHandle(client, input.name, await client.start(input));
      // Reusing a terminal must neither start a second agent nor touch it after cancellation.
      checkStart(input);
      await client.prompt(input.name, input.prompt);
      // The pre-prompt observation cannot release this turn's slot.
      return terminalHandle(client, input.name, { ...live, state: "working" });
    },
  };
  api.agents.register(provider);
}
