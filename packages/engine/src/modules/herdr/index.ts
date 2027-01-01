import { FctryError } from "@fctry/core";
import type { EngineModule } from "../../types.ts";
import { managerOf } from "../agents/manager.ts";
import { readConfig } from "../tasks/config.ts";
import { handle } from "../tasks/handle.ts";
import { herdrFor, requireHerdr, rethrow } from "./provider.ts";

export { runHerdrAction, ACTION_FAILED_OPEN } from "./actions.ts";
export { herdrFor, requireHerdr } from "./provider.ts";
export type {
  ActionRun,
  HerdrActionResult,
  HerdrClient,
  HerdrProvider,
  LiveAgent,
} from "../../../../../plugins/herdr/plugin.ts";

/** Terminal-specific commands; all launches share the same run and slot ownership. */
export const herdrModule: EngineModule = {
  name: "herdr",
  handlers: Object.fromEntries([
    handle("herdr.status", async ({}, { engine }) => {
      const { client } = (await readConfig(engine.home)).herdr;
      const provider = herdrFor(engine);
      if (!provider) return { available: false, version: null, enabled: false, client };
      const version = await provider.client(client).version().catch(rethrow);
      return { ...version, enabled: true, client };
    }),
    handle("herdr.launch", async ({ id, launcher }, { engine }) => {
      const config = await readConfig(engine.home);
      requireHerdr(engine);
      const result = await managerOf(engine)
        .launch(config, id, {
          launcher: launcher ?? "start",
          herdr: true,
        })
        .catch(rethrow);
      if (!result?.terminal) throw new FctryError("conflict", `No terminal for ${id}.`);
      const {
        name,
        prompt,
        reused,
        terminal: { workspace, pane },
      } = result;
      return { name, workspace, pane, prompt, reused };
    }),
    handle("herdr.focus", async ({ id, runId }, { engine }) => {
      const config = await readConfig(engine.home);
      const client = requireHerdr(engine).client(config.herdr.client);
      const task = engine.store.tasks.get(id);
      if (task === null) throw new FctryError("not_found", `Task ${id} not found`);
      let agent = task.agent;
      if (runId !== undefined) {
        const active = managerOf(engine).target({ id, runId }, "control");
        const terminal = active.liveHandle().terminal;
        if (!terminal || !engine.store.agentRuns.matches(runId, config.herdr.client)) {
          throw new FctryError(
            "conflict",
            "This run has no terminal in the selected Herdr client.",
          );
        }
        agent = {
          label: active.name,
          harness: active.run.harness,
          herdrWorkspace: terminal.workspace,
          herdrPane: terminal.pane,
        };
      }
      const workspace = agent === null ? null : await client.focus(agent).catch(rethrow);
      if (workspace === null) {
        throw new FctryError("not_found", `Task ${id} has no agent in herdr. Launch one first.`);
      }
      return { workspace };
    }),
  ]),
};
