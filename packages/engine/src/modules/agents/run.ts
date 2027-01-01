import {
  FctryError,
  type AgentLog,
  type AgentRun,
  type AgentRunState,
  type AgentState,
  type TaskAgent,
} from "@fctry/core";
import { now } from "../../store/table.ts";
import type { Engine } from "../../types.ts";
import { nameOf, skillPrompt } from "./launch.ts";
import type { AgentHandle, RuntimeEvent } from "./runtime.ts";

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function cardState(run: AgentRun): AgentState | null {
  if (run.endedAt !== null) return null;
  if (run.permissions.length) return "blocked";
  switch (run.state) {
    case "unknown":
    case "blocked":
    case "idle":
      return run.state;
    default:
      return "working";
  }
}

function changedRequest(previous: AgentRun, next: AgentRun) {
  return (
    previous.t3?.question?.requestId !== next.t3?.question?.requestId ||
    !!previous.t3?.approval !== !!next.t3?.approval ||
    previous.t3?.threadId !== next.t3?.threadId
  );
}

/** A live run owns its callbacks until it ends, even if a different role takes the task. */
export class Execution {
  readonly engine: Engine;
  readonly abort = new AbortController();
  readonly name: string;
  readonly #onEnd: () => void;
  run: AgentRun;
  handle: AgentHandle | null = null;
  /** Events committed before this execution started must not control it on delayed delivery. */
  afterEventId: number;
  startupResponder: AgentHandle["respond"];
  #chunk = "";
  #waitingForIdle = false;
  #pauseRequestedAt = 0;
  #stopping: Promise<void> | null = null;

  constructor(engine: Engine, run: AgentRun, onEnd: () => void) {
    this.engine = engine;
    this.afterEventId = engine.store.events.latestId();
    this.run = run;
    this.name = nameOf(run.taskId, run.role, run.runtime);
    this.#onEnd = onEnd;
  }

  log(kind: AgentLog["kind"], text: string) {
    if (this.run.endedAt !== null) return;
    this.flush();
    this.engine.store.agentRuns.log(this.run.id, { at: now(), kind, text });
  }

  /** Coalesce streamed tokens before touching SQLite. Inspect also flushes the current chunk. */
  flush() {
    if (this.#chunk === "") return;
    this.engine.store.agentRuns.log(this.run.id, { at: now(), kind: "message", text: this.#chunk });
    this.#chunk = "";
  }

  #project(previous: AgentRun, take: boolean) {
    const { taskId, projectId, id, harness } = this.run;
    const task = this.engine.store.tasks.get(taskId);
    if (task === null) return;
    const old = task.agent;
    const active = take || old?.runId === id;
    const next = cardState(this.run);
    const from = active ? (old?.state ?? null) : cardState(previous);
    if (active) {
      const terminal = this.handle?.terminal;
      const approval =
        this.run.permissions.length > 0 || (next === "blocked" && !!this.run.t3?.approval);
      const phase =
        next === "working" && (this.run.state === "starting" || this.run.state === "pausing")
          ? this.run.state
          : undefined;
      const changed =
        from !== next ||
        old?.runId !== id ||
        old.run?.phase !== phase ||
        old.run?.approval !== approval;
      if (changed || old.herdrPane !== terminal?.pane) {
        const agent: TaskAgent = {
          run: {
            runtime: this.run.runtime,
            role: this.run.role,
            approval,
            ...(phase === undefined ? {} : { phase }),
            ...(next === null ? {} : { since: changed ? this.run.lastSeenAt : old.run?.since }),
          },
          label: old?.runId === id || old?.herdrName === this.name ? old.label : this.name,
          harness,
          ...(next === null ? {} : { runId: id, state: next }),
          ...(next === null || terminal === undefined
            ? {}
            : {
                herdrName: this.name,
                herdrWorkspace: terminal.workspace,
                herdrPane: terminal.pane,
              }),
        };
        this.engine.store.tasks.update(taskId, { agent });
      }
    }
    if (
      from === next &&
      previous.state === this.run.state &&
      previous.permissions.length === this.run.permissions.length &&
      !changedRequest(previous, this.run)
    )
      return;
    // Adopting a pre-upgrade terminal with an unchanged state is not a transition.
    if (take && old?.herdrName === this.name && old.runId === undefined && from === next) return;
    this.engine.emit({
      projectId,
      taskId,
      type: "agent.state_changed",
      actor: "system",
      data: { name: this.name, from, to: next },
    });
  }

  update(patch: Partial<AgentRun>, take = false) {
    if (this.run.endedAt !== null) return;
    this.engine.store.transaction(() => {
      const previous = this.run;
      this.run = this.engine.store.agentRuns.update(previous.id, { ...patch, lastSeenAt: now() });
      if (
        take ||
        previous.state !== this.run.state ||
        patch.permissions !== undefined ||
        changedRequest(previous, this.run)
      )
        this.#project(previous, take);
    });
  }

  attach(handle: AgentHandle, take = true) {
    this.startupResponder = undefined;
    this.handle = handle;
    const terminal = handle.terminal;
    const state =
      terminal === undefined
        ? this.run.state === "starting"
          ? "working"
          : this.run.state
        : terminal.state === "done"
          ? "idle"
          : terminal.state;
    this.update(
      {
        state,
        attachedAt: this.run.attachedAt ?? now(),
        capabilities: handle.capabilities,
        externalSessionId: handle.sessionId,
      },
      take,
    );
  }

  /** Herdr has no turn-end acknowledgement. Don't mistake the first idle poll for a handover. */
  observeTerminal(observed: AgentState, connected = true) {
    const state = observed === "done" ? "idle" : observed;
    if (this.run.state === "pausing") {
      if (Date.now() - this.#pauseRequestedAt < 120_000) {
        if (connected) this.update({});
        return;
      }
      const error =
        "No handover received after two minutes. Check the terminal or request a pause again.";
      this.log("error", error);
      this.update({ state, error });
    } else if (connected || this.run.state !== state) {
      this.update({ state });
    }
  }

  /** A task entering another role must not keep showing the previous role's terminal. */
  detachCard() {
    const { taskId, projectId, id } = this.run;
    this.engine.store.transaction(() => {
      const agent = this.engine.store.tasks.get(taskId)?.agent;
      if (agent?.runId !== id) return;
      this.engine.store.tasks.update(taskId, {
        agent: {
          label: agent.label,
          harness: agent.harness,
          run: { runtime: this.run.runtime, role: this.run.role, approval: false },
        },
      });
      this.engine.emit({
        projectId,
        taskId,
        type: "agent.state_changed",
        actor: "system",
        data: { name: this.name, from: agent.state ?? null, to: null },
      });
    });
  }

  finish(state: "stopped" | "paused" | "failed", error: string | null = null) {
    if (this.run.endedAt !== null) return;
    this.engine.store.transaction(() => {
      this.log(
        error === null ? "status" : "error",
        error ?? (state === "paused" ? "Handover saved." : "Run stopped."),
      );
      this.update({
        state,
        error,
        endedAt: now(),
        permissions: [],
        ...(this.run.t3 && { t3: { ...this.run.t3, question: undefined, approval: false } }),
      });
    });
    this.startupResponder = undefined;
    this.#onEnd();
  }

  /** A changed plugin loses access to this run immediately. Only durable bindings can reconnect. */
  async releaseProvider() {
    if (this.run.endedAt !== null) return;
    const handle = this.handle;
    this.handle = null;
    this.startupResponder = undefined;
    if (this.run.t3 || (this.run.runtime === "herdr" && this.run.attachedAt)) {
      this.#waitingForIdle = false;
      this.update({
        state: "unknown",
        permissions: [],
        ...(this.run.t3 && { t3: { ...this.run.t3, question: undefined, approval: false } }),
      });
      await handle?.disconnect?.();
      return;
    }
    this.abort.abort();
    this.finish("failed", "The agent plugin changed. Review it in Plugins before starting again.");
    await handle?.stop();
  }

  /** Release only our local reservation. An unreachable server cannot confirm an interrupt. */
  async detach() {
    if (
      this.#stopping ||
      this.run.runtime !== "t3" ||
      !this.run.t3 ||
      this.run.endedAt !== null ||
      this.run.state !== "unknown"
    ) {
      throw new FctryError("conflict", "Only an unreachable T3 Code run can be detached locally.");
    }
    // Recovery may still be attaching the client. A late result must not reattach this run.
    this.abort.abort();
    this.finish(
      "stopped",
      "Detached locally. The thread may still be running in T3 Code. Check it before starting other work.",
    );
    await this.handle?.disconnect?.();
  }

  async stop(state: "paused" | "stopped" = "stopped") {
    if (this.run.endedAt !== null) return;
    if (this.#stopping !== null) return this.#stopping;
    if (this.handle === null && this.run.runtime === "herdr" && this.run.state !== "starting") {
      throw new FctryError("conflict", "Reconnect to Herdr to stop the original terminal.");
    }
    if (this.handle === null && this.run.runtime === "t3" && this.run.t3) {
      throw new FctryError("conflict", "Reconnect to T3 Code to stop the original thread.");
    }
    this.#stopping = (async () => {
      if (this.handle === null) this.abort.abort();
      else await this.handle.stop();
      this.finish(state);
    })();
    try {
      await this.#stopping;
    } finally {
      this.#stopping = null;
    }
  }

  liveHandle(): AgentHandle {
    if (this.handle === null || this.run.endedAt !== null || this.#stopping !== null) {
      throw new FctryError("conflict", `Run ${this.run.id} is not ready for input.`);
    }
    return this.handle;
  }

  async send(kind: "prompt" | "steer" | "followUp", text: string) {
    const handle = this.liveHandle();
    const previous = this.run.state;
    if (kind === "prompt") {
      if (previous !== "idle" && (previous !== "unknown" || this.run.runtime !== "herdr")) {
        throw new FctryError("conflict", "Wait for an idle agent or steer the running turn.");
      }
      this.update({ state: "working", error: null }, true);
    } else if (previous !== "working") {
      throw new FctryError("conflict", `${kind} requires a working agent.`);
    }
    try {
      if (kind === "prompt") await handle.prompt(text);
      else if (kind === "steer" && handle.steer) await handle.steer(text);
      else if (kind === "followUp" && handle.followUp) await handle.followUp(text);
      else throw new FctryError("conflict", `${kind} is not supported.`);
      this.log("prompt", text);
    } catch (error) {
      if (kind === "prompt" && this.run.state === "working") this.update({ state: previous });
      throw error;
    }
  }

  async interrupt() {
    const handle = this.liveHandle();
    if (!handle.capabilities.interrupt || this.run.state === "idle") {
      throw new FctryError("conflict", "No interruptible turn is running.");
    }
    this.#waitingForIdle = false;
    if (this.run.state === "pausing") this.update({ state: "working" });
    await handle.interrupt();
    this.log("status", "Interrupt requested.");
  }

  async respond(requestId: string, optionId: string) {
    const permission = this.run.permissions.find((p) => p.requestId === requestId);
    if (
      this.#stopping !== null ||
      this.abort.signal.aborted ||
      !permission?.options.some((o) => o.id === optionId)
    ) {
      throw new FctryError("conflict", "This permission request or option is no longer available.");
    }
    if (this.handle?.respond) await this.handle.respond(requestId, optionId);
    else if (this.startupResponder) await this.startupResponder(requestId, optionId);
    else throw new FctryError("conflict", "The agent cannot accept a response right now.");
    this.log("status", `Permission ${requestId}: ${optionId}`);
  }

  async answer(requestId: string, answers: Record<string, string | string[]>) {
    const handle = this.liveHandle();
    if (
      this.run.state !== "blocked" ||
      this.run.t3?.question?.requestId !== requestId ||
      !handle.answer
    ) {
      throw new FctryError("conflict", "This question is no longer waiting for an answer.");
    }
    try {
      await handle.answer(requestId, answers);
    } catch (error) {
      throw new FctryError("conflict", messageOf(error));
    }
    this.log("status", "Answer sent to T3 Code.");
  }

  async pause() {
    const handle = this.liveHandle();
    const previous = this.run.state;
    if (this.run.runtime === "t3" && (previous === "blocked" || previous === "unknown")) {
      throw new FctryError(
        "conflict",
        "Check the pending request or connection in T3 Code before requesting a handover.",
      );
    }
    if (previous === "pausing") throw new FctryError("conflict", "A handover is already pending.");
    this.#pauseRequestedAt = Date.now();
    this.update({ state: "pausing", error: null });
    try {
      if (previous === "working" && handle.steer !== undefined) {
        await this.#handover(true);
      } else if (
        this.run.runtime !== "herdr" &&
        (previous === "working" || previous === "blocked")
      ) {
        // ACP forbids a second prompt before the cancelled turn completes.
        this.#waitingForIdle = true;
        await handle.interrupt();
      } else {
        await this.#handover(false);
      }
    } catch (error) {
      this.#waitingForIdle = false;
      this.update({ state: previous });
      throw error;
    }
  }

  async #handover(steer: boolean) {
    const handle = this.liveHandle();
    const prompt = skillPrompt("pause", this.run.taskId, this.run.role);
    if (steer && handle.steer) await handle.steer(prompt);
    else await handle.prompt(prompt);
    this.log("prompt", prompt);
  }

  #state(state: AgentRunState) {
    if (this.run.runtime === "t3" && (state === "blocked" || state === "unknown")) {
      if (this.run.state !== state) this.update({ state });
      return;
    }
    if (this.run.state === "pausing") {
      if (state !== "idle") return;
      if (this.#waitingForIdle) {
        this.#waitingForIdle = false;
        void this.#handover(false).catch((error: unknown) => {
          this.log("error", messageOf(error));
          this.update({ state: "idle", error: messageOf(error) });
        });
      } else if (this.engine.store.tasks.get(this.run.taskId)?.status !== "paused") {
        const error = "The turn ended without a handover. The task is still active.";
        this.log("error", error);
        this.update({ state: "idle", error });
      }
      return;
    }
    if (this.run.state !== state) this.update({ state });
  }

  receive(event: RuntimeEvent) {
    if (this.run.endedAt !== null || this.#stopping !== null) return;
    switch (event.type) {
      case "t3":
        this.flush();
        this.update({ t3: event.value, externalSessionId: event.value.threadId });
        break;
      case "exit":
        if (
          this.engine.store.tasks.get(this.run.taskId)?.status === "paused" &&
          this.run.state === "pausing"
        ) {
          this.finish("paused");
        } else {
          this.finish("failed", event.error ?? "The agent process exited unexpectedly.");
        }
        break;
      case "log":
        if (event.kind === "message") {
          if (this.#chunk.length + event.text.length > 4096) this.flush();
          let offset = 0;
          while (event.text.length - offset > 4096) {
            this.log("message", event.text.slice(offset, offset + 4096));
            offset += 4096;
          }
          this.#chunk += event.text.slice(offset);
        } else this.log(event.kind, event.text);
        break;
      case "state":
        this.flush();
        this.#state(event.state);
        break;
      case "model": {
        const model = event.model?.trim();
        const effort = event.effort?.trim();
        if ((model && model !== this.run.model) || (effort && effort !== this.run.effort)) {
          // The state may not change, so nothing else tells the Agents page to read the run again.
          this.engine.store.transaction(() => {
            this.update({ ...(model && { model }), ...(effort && { effort }) });
            const { projectId, taskId, id, model: current, effort: level } = this.run;
            this.engine.emit({
              projectId,
              taskId,
              type: "agent.model_changed",
              actor: "system",
              data: { name: this.name, runId: id, model: current, effort: level },
            });
          });
        }
        break;
      }
      case "permission":
        this.update({
          ...(this.startupResponder && {
            capabilities: { ...this.run.capabilities, approvals: true },
          }),
          state: this.run.state === "pausing" ? "pausing" : "blocked",
          permissions: [...this.run.permissions, event.permission],
        });
        break;
      case "resolved": {
        const permissions = this.run.permissions.filter((p) => p.requestId !== event.requestId);
        this.update({
          permissions,
          state:
            permissions.length === 0 && this.run.state === "blocked" ? "working" : this.run.state,
        });
        break;
      }
    }
  }
}
