import { FctryError, type RuntimeCapabilities } from "@fctry/core";
import type { HerdrClient, LiveAgent } from "../../herdr/client.ts";
import { checkStart } from "../../herdr/connector.ts";
import type { AgentHandle, AgentRuntime } from "../runtime.ts";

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
export function terminalHandle(
  client: HerdrClient,
  name: string,
  terminal: LiveAgent,
): AgentHandle {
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

/**
 * A terminal discovered by name takes just the new prompt, not a second start. A cancelled or
 * stale start prompts nothing and leaves that terminal, which it did not make, alone.
 */
export function herdrRuntime(client: HerdrClient, live: LiveAgent | null): AgentRuntime {
  return {
    id: "herdr",
    async start(input) {
      if (!live) return terminalHandle(client, input.name, await client.start(input));
      checkStart(input);
      await client.prompt(input.name, input.prompt);
      // The pre-prompt observation cannot release this turn's slot.
      return terminalHandle(client, input.name, { ...live, state: "working" });
    },
  };
}
