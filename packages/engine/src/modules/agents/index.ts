import { FctryError, type AgentRun, type CommandParsedInput } from "@fctry/core";
import { recordError } from "../../engine.ts";
import type { Engine, EngineModule } from "../../types.ts";
import { clientFor, type HerdrClient } from "../herdr/client.ts";
import { readConfig } from "../tasks/config.ts";
import { handle } from "../tasks/handle.ts";
import { continueWithoutAgent } from "../tasks/sessions.ts";
import { managerOf } from "./manager.ts";
import { Scheduler } from "./scheduler.ts";

interface Services {
  timer: NodeJS.Timeout;
  polling: Promise<void> | null;
  scheduler: Scheduler;
}
const services = new WeakMap<Engine, Services>();

/** Explicit refresh also discovers terminals recorded before the agent run migration. */
export async function pollAgents(engine: Engine, client: HerdrClient) {
  await managerOf(engine).poll(client, true);
}

async function launch(
  engine: Engine,
  id: string,
  options: {
    launcher?: string | undefined;
    steering?: string | undefined;
    runId?: string | undefined;
    resume?: boolean;
    pausedStage?: string | undefined;
  },
) {
  const config = await readConfig(engine.home);
  const result = await managerOf(engine).launch(config, id, options);
  if (!result) throw new FctryError("conflict", `No agent started for ${id}.`);
  services.get(engine)?.scheduler.cancel(id, result.run.role);
  return result.run;
}

async function send(
  engine: Engine,
  input: CommandParsedInput<"agent.prompt">,
  kind: "prompt" | "steer" | "followUp",
): Promise<AgentRun> {
  const manager = managerOf(engine);
  const config = await readConfig(engine.home);
  const active = manager.target(input);
  if (kind === "prompt") await manager.prompt(config, active, input.message);
  else await active.send(kind, input.message);
  return active.run;
}

export const agentsModule: EngineModule = {
  name: "agents",
  handlers: Object.fromEntries([
    handle("agent.list", (input, { engine }) => engine.store.agentRuns.list(input)),
    handle("agent.inspect", (input, { engine }) => managerOf(engine).inspect(input)),
    handle("agent.start", ({ id, ...options }, { engine }) => launch(engine, id, options)),
    handle("agent.resume", ({ id, ...options }, { engine, actor }) => {
      if (
        options.runId === undefined &&
        continueWithoutAgent(engine, id, actor, options.pausedStage)
      )
        return null;
      return launch(engine, id, { ...options, resume: true });
    }),
    handle("agent.prompt", (input, { engine }) => send(engine, input, "prompt")),
    handle("agent.steer", (input, { engine }) => send(engine, input, "steer")),
    handle("agent.follow-up", (input, { engine }) => send(engine, input, "followUp")),
    handle("agent.respond", async (input, { engine }) => {
      const active = managerOf(engine).target(input, "respond");
      await active.respond(input.requestId, input.optionId);
      return active.run;
    }),
    handle("agent.interrupt", async (input, { engine }) => {
      const active = managerOf(engine).target(input, "control");
      await active.interrupt();
      return active.run;
    }),
    handle("agent.pause", async (input, { engine }) => {
      const config = await readConfig(engine.home);
      const manager = managerOf(engine);
      const active = manager.target(input);
      if (active.run.state === "idle") manager.checkSlot(config, active);
      services.get(engine)?.scheduler.cancel(input.id, active.run.role);
      await active.pause();
      return active.run;
    }),
    handle("agent.stop", async (input, { engine }) => {
      const active = managerOf(engine).target(input, "control");
      services.get(engine)?.scheduler.cancel(input.id, active.run.role);
      await active.stop();
      return active.run;
    }),
  ]),
  start(engine) {
    const manager = managerOf(engine);
    const scheduler = new Scheduler(manager);
    async function refresh(adopt: boolean) {
      try {
        const config = await readConfig(engine.home);
        if (!services.has(engine)) return;
        await scheduler.drain(config);
        await manager.poll(config.herdr.enabled ? clientFor(config) : null, adopt);
      } catch (error) {
        recordError(engine, "agents", error);
      }
    }
    function poll(adopt: boolean) {
      if (service.polling) return;
      service.polling = refresh(adopt).finally(() => {
        service.polling = null;
      });
    }
    const timer = setInterval(poll, 5000, false);
    timer.unref();
    const service: Services = { timer, scheduler, polling: null };
    services.set(engine, service);
    manager.recover();
    // Herdr can be offline. Neither daemon readiness nor dispatch waits for its CLI.
    poll(true);
  },
  async stop(engine) {
    const service = services.get(engine);
    if (!service) return;
    clearInterval(service.timer);
    services.delete(engine);
    service.scheduler.close();
    await Promise.all([service.polling, managerOf(engine).close()]);
  },
  onEvent(event, engine) {
    return services.get(engine)?.scheduler.event(event);
  },
};
