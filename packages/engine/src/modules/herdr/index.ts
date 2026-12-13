import { FctryError } from "@fctry/core";
import type { EngineModule } from "../../types.ts";
import { managerOf } from "../agents/manager.ts";
import { readConfig } from "../tasks/config.ts";
import { handle } from "../tasks/handle.ts";
import { clientFor } from "./client.ts";
import { requireEnabled } from "./connector.ts";

export { runHerdrAction, ACTION_FAILED_OPEN } from "./actions.ts";
export type { HerdrActionResult } from "./client.ts";

/** Terminal-specific commands; all launches share the same run and slot ownership. */
export const herdrModule: EngineModule = {
  name: "herdr",
  handlers: Object.fromEntries([
    handle("herdr.status", async ({}, { engine }) => {
      const config = await readConfig(engine.home);
      const version = await clientFor(config).version();
      return { ...version, enabled: config.herdr.enabled, client: config.herdr.client };
    }),
    handle("herdr.launch", async ({ id, launcher }, { engine }) => {
      const config = await requireEnabled(engine.home);
      const result = await managerOf(engine).launch(config, id, {
        launcher: launcher ?? "start",
        herdr: true,
      });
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
      const config = await requireEnabled(engine.home);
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
      const workspace = agent === null ? null : await clientFor(config).focus(agent);
      if (workspace === null) {
        throw new FctryError("not_found", `Task ${id} has no agent in herdr. Launch one first.`);
      }
      return { workspace };
    }),
  ]),
};
