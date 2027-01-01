import {
  FctryError,
  agentStage,
  stageOf,
  type Config,
  type FactoryEvent,
  type SessionRole,
} from "@fctry/core";
import { recordError } from "../../engine.ts";
import { load, parsedSpec } from "../../flow.ts";
import { readConfig } from "../tasks/config.ts";
import { resolveLaunch } from "./launch.ts";
import { type AgentManager, SlotsFull } from "./manager.ts";

interface Dispatch {
  stage: string;
  role: SessionRole;
  launcher: "start" | "review" | "continue";
  failures: number;
  due: number;
}

/** Only process events can enqueue work. Capacity and retry never move a task or replay a turn. */
export class Scheduler {
  readonly #manager: AgentManager;
  readonly #queue = new Map<string, Dispatch>();

  constructor(manager: AgentManager) {
    this.#manager = manager;
  }

  cancel(id: string, role?: SessionRole) {
    if (role === undefined || this.#queue.get(id)?.role === role) this.#queue.delete(id);
  }

  close() {
    this.#queue.clear();
  }

  /**
   * A reviewer's stage is finished once the task left it, after an approve or changes requested
   * alike. Its managed process ends at its next idle, never mid-turn, so it can still finish its
   * last `task_get` and report. Checked against the live state, so a delayed event never ends a
   * reviewer that owns the stage again. Herdr's idle is a guess from a poll; its terminal stays.
   */
  async #retire(id: string) {
    const manager = this.#manager;
    const reviewer = manager.current(id, "reviewer");
    if (reviewer?.run.runtime === "herdr" || reviewer?.run.state !== "idle") return;
    const engine = manager.engine;
    const task = engine.store.tasks.get(id);
    // A move can also pause the task. Its pause event records the handover and paused state.
    if (task?.status !== "active") return;
    const process = engine.processes.effective(task.project_id, task.process_id);
    if (agentStage(process, task)?.role === "reviewer") return;
    await reviewer.stop();
  }

  async event(event: FactoryEvent) {
    const id = event.taskId;
    if (!id) return;
    const manager = this.#manager;
    const engine = manager.engine;
    if (event.type === "agent.state_changed") {
      if (event.data.to === "idle") await this.#retire(id);
      if (event.data.to === "idle" || event.data.to === null) await this.drain();
      return;
    }
    // A reviewer that went idle before the move was delivered gets no later idle event.
    if (event.type === "task.stage_changed") await this.#retire(id);
    if (event.type === "session.started") {
      const active = manager.current(id, event.data.role);
      if (active && event.id > active.afterEventId && event.actor === "agent")
        active.update({ factorySessionId: event.data.sessionId });
      this.cancel(id, event.data.role);
      return;
    }
    if (
      event.type === "task.paused" ||
      (event.type === "task.status_changed" && event.data.to !== "active")
    ) {
      this.cancel(id);
      // task.paused is emitted in the same commit as the real handover. Never infer one from exit.
      if (event.type === "task.status_changed" && event.data.to === "paused") return;
      for (const active of manager.live.values()) {
        if (active.run.taskId !== id || event.id <= active.afterEventId) continue;
        if (event.type === "task.paused" && active.run.state === "pausing") {
          await active.stop("paused");
        } else if (active.run.runtime !== "herdr" || active.run.state === "starting") {
          await active.stop(event.type === "task.paused" ? "paused" : "stopped");
        }
      }
      return;
    }
    if (
      event.type !== "task.created" &&
      event.type !== "spec.updated" &&
      event.type !== "task.stage_changed" &&
      event.type !== "task.overridden"
    )
      return;
    if (event.type === "task.stage_changed" && event.data.override) return;
    const task = engine.store.tasks.get(id);
    if (task?.status !== "active" || engine.store.events.stageEntryId(id) > event.id) return;
    if (event.type === "task.overridden") {
      this.cancel(id);
      for (const active of manager.live.values()) {
        if (active.run.taskId !== id || event.id <= active.afterEventId) continue;
        if (active.run.runtime !== "herdr" || active.run.state === "starting") await active.stop();
        else active.detachCard();
      }
      if (event.data.mode !== "continue") return;
    }
    if (task.automation_held) return;
    const process = engine.processes.effective(task.project_id, task.process_id);
    let launcher: Dispatch["launcher"];
    if (event.type === "task.stage_changed" || event.type === "task.overridden") {
      if (task.stage !== (event.type === "task.stage_changed" ? event.data.to : event.data.stage))
        return;
      this.cancel(id);
      const to = stageOf(process, task.stage);
      const owner = to?.driver === "agent" ? (to.role ?? "worker") : null;
      for (const active of manager.live.values()) {
        if (
          active.run.taskId !== id ||
          active.run.role === owner ||
          event.id <= active.afterEventId
        )
          continue;
        if (!active.handle && !active.run.attachedAt && active.run.state !== "unknown") {
          await active.stop();
        } else if (owner !== null) active.detachCard();
      }
      if (owner === null) return;
      const role = owner;
      const from = stageOf(
        process,
        event.type === "task.stage_changed" ? event.data.from : event.data.fromStage,
      )?.driver;
      // task.start itself leaves the first human stage and opens the requested role's session.
      if (from === "human" && engine.store.sessions.listOpen(id, role).length) return;
      if (role === "reviewer") launcher = "review";
      else launcher = "continue";
    } else {
      if (
        task.stage !== "ready" ||
        process.stages[0]?.id !== task.stage ||
        (task.process_id === "core/build" && task.input?.manualStart === true) ||
        task.started_at !== null
      )
        return;
      if (parsedSpec(task)?.ok !== true || engine.store.agentRuns.latest(id)) return;
      launcher = "start";
    }
    const stage = agentStage(process, task);
    if (!stage) return;
    this.#queue.set(id, {
      stage: task.stage,
      role: stage.role ?? "worker",
      launcher,
      failures: 0,
      due: 0,
    });
    await this.drain();
  }

  /** Launches belong to the manager, never to the engine's serial event queue. */
  async drain(settings?: Config) {
    if (!this.#queue.size) return;
    const manager = this.#manager;
    const engine = manager.engine;
    const config = settings ?? (await readConfig(engine.home));
    for (const [id, job] of this.#queue) {
      if (job.due > Date.now() || manager.launching(id)) continue;
      const task = engine.store.tasks.get(id);
      if (task?.status !== "active" || task.automation_held || task.stage !== job.stage) {
        this.cancel(id);
        continue;
      }
      let remote = false;
      const failed = (error: unknown) => {
        if (error instanceof SlotsFull || this.#queue.get(id) !== job) return;
        const retryable =
          !(error instanceof FctryError) ||
          error.code === "herdr_unavailable" ||
          error.code === "conflict";
        // A lost T3 reply can hide a successful launch. Only the original session can reconcile it.
        if (!remote && retryable && job.failures < config.scheduler.maxRetries) {
          job.failures++;
          job.due = Date.now() + 5000 * 2 ** (job.failures - 1);
        } else {
          this.cancel(id);
          recordError(engine, "agent.launch", error, { projectId: task.project_id, taskId: id });
        }
      };
      try {
        const loaded = load(engine, id);
        const auto = loaded.project.settings.autoLaunch;
        if (
          (job.launcher === "start" &&
            (!config.scheduler.autoLaunch || parsedSpec(task)?.ok !== true)) ||
          (job.launcher === "review" && !auto.reviewer)
        ) {
          this.cancel(id);
          continue;
        }
        const plan = resolveLaunch(engine, config, loaded, { automatic: true });
        remote = plan?.runtime === "t3" || !!plan?.runtime.startsWith("plugin/");
        if (plan?.role !== job.role) {
          this.cancel(id);
          continue;
        }
        const current = manager.current(id, job.role);
        const outgoing = manager.current(id, job.role === "worker" ? "reviewer" : "worker");
        if (outgoing && outgoing.run.runtime !== "herdr" && outgoing.run.state !== "idle") continue;
        if (
          current &&
          (current.run.state === "pausing" ||
            (current.run.runtime !== "herdr" && current.run.state !== "idle"))
        )
          continue;
        void manager
          .launch(config, id, {
            stage: job.stage,
            launcher: job.launcher,
            onlyIfLive: job.launcher === "continue" && !auto.worker,
          })
          .then(() => {
            if (this.#queue.get(id) === job) this.cancel(id);
          }, failed);
      } catch (error) {
        failed(error);
      }
    }
  }
}
