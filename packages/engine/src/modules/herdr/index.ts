import { FctryError, isEventType, stageOf } from "@fctry/core";
import type { CommandName, CommandOutput, CommandParsedInput, FactoryEvent } from "@fctry/core";
import { recordError } from "../../engine.ts";
import type { Engine, EngineModule, Handler } from "../../types.ts";
import { readConfig } from "../tasks/config.ts";
import { clientFor } from "./client.ts";
import { requireEnabled } from "./connector.ts";
import { launch, pollAgents } from "./launch.ts";

export { runHerdrAction, ACTION_FAILED_OPEN } from "./actions.ts";
export type { HerdrActionResult } from "./client.ts";
export { pollAgents } from "./launch.ts";

/** How often the state of every task's herdr agent is read. */
export const POLL_INTERVAL_MS = 5000;

function handle<N extends CommandName>(
  name: N,
  fn: (
    input: CommandParsedInput<N>,
    ctx: { engine: Engine },
  ) => CommandOutput<N> | Promise<CommandOutput<N>>,
): [N, Handler] {
  // `invoke` parsed `input` with `definitions[name].input` before calling the handler.
  const typed = fn as (input: unknown, ctx: { engine: Engine }) => unknown;
  return [name, typed];
}

/**
 * Auto-launch on a stage change while herdr is enabled: entering a reviewer stage launches the
 * `review` launcher when the project's `autoLaunch.reviewer` is on; entering a worker agent stage
 * from an agent or system stage (back from review or gate, or on to the next agent stage) prompts
 * the live worker with the `continue` launcher, or launches one when `autoLaunch.worker` is on.
 */
async function autoLaunch(
  engine: Engine,
  event: FactoryEvent<"task.stage_changed">,
): Promise<void> {
  if (event.taskId === null) return;
  const config = await readConfig(engine.home);
  if (!config.herdr.enabled) return;
  const task = engine.store.tasks.get(event.taskId);
  if (task?.status !== "active" || task.stage !== event.data.to) return;
  const project = engine.store.projects.get(task.project_id);
  if (project === null) return;
  const process = engine.processes.effective(project.id, task.process_id);
  const to = stageOf(process, event.data.to);
  if (to?.driver !== "agent") return;
  if (to.role === "reviewer") {
    if (project.settings.autoLaunch.reviewer) await launch(engine, config, task.id, "review");
    return;
  }
  const from = stageOf(process, event.data.from)?.driver;
  if (from !== "agent" && from !== "system") return;
  await launch(engine, config, task.id, "continue", {
    onlyIfLive: !project.settings.autoLaunch.worker,
  });
}

const timers = new Set<NodeJS.Timeout>();

/** The herdr connector: status, launch, focus, the agent state poll and auto-launch. */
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
      const result = await launch(engine, config, id, launcher ?? "start");
      if (result === null) throw new FctryError("internal", `Launch of ${id} started no agent`);
      return result;
    }),
    handle("herdr.focus", async ({ id }, { engine }) => {
      const config = await requireEnabled(engine.home);
      const task = engine.store.tasks.get(id);
      if (task === null) throw new FctryError("not_found", `Task ${id} not found`);
      const workspace = task.agent === null ? null : await clientFor(config).focus(task.agent);
      if (workspace === null) {
        throw new FctryError("not_found", `Task ${id} has no agent in herdr. Launch one first.`);
      }
      return { workspace };
    }),
  ]),
  start(engine) {
    let running = false;
    const timer = setInterval(() => {
      if (running) return;
      running = true;
      void (async () => {
        try {
          const config = await readConfig(engine.home);
          if (config.herdr.enabled) await pollAgents(engine, clientFor(config));
        } catch (error) {
          recordError(engine, "herdr", error);
        } finally {
          running = false;
        }
      })();
    }, POLL_INTERVAL_MS);
    timer.unref();
    timers.add(timer);
  },
  stop() {
    for (const timer of timers) clearInterval(timer);
    timers.clear();
  },
  async onEvent(event, engine) {
    if (isEventType(event, "task.stage_changed")) await autoLaunch(engine, event);
  },
};
