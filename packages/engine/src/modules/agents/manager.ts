import { randomUUID } from "node:crypto";
import {
  CORE_PLUGIN_ID,
  FctryError,
  agentStage,
  forwardTransition,
  herdrAgentName,
  parseRef,
  runtimePluginId,
  withSteering,
  type AgentRun,
  type AgentRuntimeId,
  type Config,
  type RuntimeCapabilities,
  type CommandParsedInput,
  type SessionRole,
  type Task,
} from "@fctry/core";
import { ensureWorktree, load, parsedSpec, refuseStatus } from "../../flow.ts";
import { readManifest } from "../../process-loader.ts";
import { now } from "../../store/table.ts";
import type { Engine } from "../../types.ts";
import { herdrFor, requireHerdr, type HerdrClient, type LiveAgent } from "../herdr/index.ts";
import { hostOf } from "../plugins/index.ts";
import { cliCommand, firstPrompt, launchersFor, resolveLaunch } from "./launch.ts";
import {
  checkHandle,
  discardHandle,
  pluginEvents,
  providerError,
  t3Provider,
} from "./providers.ts";
import { Execution, messageOf } from "./run.ts";
import type { AgentHandle, AgentRuntime } from "./runtime.ts";
import { acpRuntime } from "./runtimes/acp.ts";
import { piRuntime } from "./runtimes/pi.ts";

const headless = { acp: acpRuntime, pi: piRuntime } satisfies Record<string, AgentRuntime>;
const starting: RuntimeCapabilities = {
  resume: false,
  approvals: false,
  streaming: false,
  terminalAttach: false,
  steering: false,
  followUp: false,
  interrupt: false,
  stop: true,
};

type Target = CommandParsedInput<"agent.inspect">;
interface LaunchOptions {
  launcher?: string | undefined;
  steering?: string | undefined;
  expectedAgent?: CommandParsedInput<"agent.start">["expectedAgent"];
  herdr?: boolean;
  onlyIfLive?: boolean;
  resume?: boolean;
  runId?: string | undefined;
  pausedStage?: string | undefined;
  /** Ignore an obsolete scheduler decision after any asynchronous preparation. */
  stage?: string;
}

interface LaunchResult {
  run: AgentRun;
  name: string;
  prompt: string;
  reused: boolean;
  terminal: AgentHandle["terminal"];
}

export class SlotsFull extends FctryError {
  constructor() {
    super("conflict", "All agent slots are busy. Wait for a turn to finish or stop an agent.");
  }
}

function key(taskId: string, role: SessionRole) {
  return `${taskId}:${role}`;
}

/** A daemon is the sole writer of its home. Reserve before the first await that can start work. */
export class AgentManager {
  readonly engine: Engine;
  readonly live = new Map<string, Execution>();
  readonly #launches = new Map<string, Promise<unknown>>();
  readonly #reservations = new Set<string>();
  readonly #shutdown = new AbortController();

  constructor(engine: Engine) {
    this.engine = engine;
  }

  current(id: string, role: SessionRole) {
    return this.live.get(key(id, role));
  }

  launching(id: string) {
    return this.#launches.has(id);
  }

  find({ id, runId }: Target): AgentRun {
    const repo = this.engine.store.agentRuns;
    let run: AgentRun | null;
    if (runId === undefined) {
      const { task, process } = load(this.engine, id);
      const stage = agentStage(process, task);
      run = stage === null ? repo.latest(id) : repo.latest(id, stage.role ?? "worker");
    } else {
      // History and stopping a known run must still work when its plugin was disabled.
      run = repo.get(runId);
    }
    if (run?.taskId !== id) throw new FctryError("not_found", `No matching agent run for ${id}.`);
    return run;
  }

  target(input: Target, action: "work" | "control" | "respond" = "work"): Execution {
    const run = this.find(input);
    const active = this.current(input.id, run.role);
    if (active?.run.id !== run.id)
      throw new FctryError("conflict", `Run ${run.id} is no longer live.`);
    if (
      action !== "control" &&
      runtimePluginId(run.runtime) &&
      !hostOf(this.engine).agentProvider(run.runtime, run.projectId)
    )
      throw new FctryError("conflict", "This agent plugin is no longer active. Check Plugins.");
    if (action === "respond") {
      // Only a human with this run's exact outstanding request can answer it. A worker awaiting
      // gate_get or a reviewer finishing task_get can still be in its last turn after a move.
      const { task } = load(this.engine, input.id);
      if (task.status !== "paused") refuseStatus(task);
    } else if (action === "work") {
      const { task, process } = load(this.engine, input.id);
      refuseStatus(task);
      const stage = agentStage(process, task);
      if (!stage || (stage.role ?? "worker") !== run.role) {
        throw new FctryError("conflict", `The ${run.role} no longer owns this stage.`);
      }
    }
    return active;
  }

  inspect(input: Target) {
    const run = this.find(input);
    const active = this.current(input.id, run.role);
    if (active?.run.id === run.id) active.flush();
    return { run, logs: this.engine.store.agentRuns.logs(run.id) };
  }

  checkSlot(config: Config, except?: Execution) {
    let used = this.#reservations.size;
    for (const active of this.live.values()) {
      if (active !== except && active.run.state !== "idle") used++;
    }
    if (used >= config.scheduler.maxConcurrentAgents) throw new SlotsFull();
  }

  #track(run: AgentRun) {
    const id = key(run.taskId, run.role);
    const active = new Execution(this.engine, run, () => {
      this.live.delete(id);
    });
    this.live.set(id, active);
    return active;
  }

  #canFollowUp(execution: Execution) {
    if (this.#shutdown.signal.aborted || execution.run.endedAt !== null) return false;
    const { taskId, id, role } = execution.run;
    if (
      runtimePluginId(execution.run.runtime) &&
      !hostOf(this.engine).agentProvider(execution.run.runtime, execution.run.projectId)
    )
      return false;
    const current = this.engine.store.tasks.get(taskId);
    if (current?.status !== "active" || current.automation_held || current.agent?.runId !== id)
      return false;
    const process = this.engine.processes.effective(current.project_id, current.process_id);
    const owner = agentStage(process, current);
    return owner !== null && (owner.role ?? "worker") === role;
  }

  #create(
    task: Task,
    role: SessionRole,
    runtime: AgentRun["runtime"],
    harness: string,
    cwd: string,
    identity: string,
    launch: AgentRun["launch"] = null,
  ) {
    const ts = now();
    const run = this.engine.store.agentRuns.insert(
      {
        id: randomUUID(),
        taskId: task.id,
        projectId: task.project_id,
        title: task.title,
        role,
        runtime,
        harness,
        launch,
        model: null,
        effort: null,
        cwd,
        startedAt: ts,
        attachedAt: null,
        lastSeenAt: ts,
        endedAt: null,
        factorySessionId: null,
        externalSessionId: null,
        state: "starting",
        permissions: [],
        capabilities: starting,
        error: null,
      },
      identity,
    );
    return this.#track(run);
  }

  prompt(config: Config, active: Execution, message: string) {
    this.checkSlot(config, active);
    const send = () => active.send("prompt", message);
    // Herdr's pane check and prompt are separate requests. An intervening idle poll is stale.
    return active.run.runtime === "herdr" ? this.#exclusive(active.run.taskId, send) : send();
  }

  launch(config: Config, id: string, options: LaunchOptions = {}): Promise<LaunchResult | null> {
    return this.#exclusive(id, () => this.#start(config, id, options));
  }

  #exclusive<T>(id: string, start: () => Promise<T>): Promise<T> {
    if (this.#shutdown.signal.aborted || this.#launches.has(id)) {
      throw new FctryError(
        "conflict",
        `A launch for ${id} is already in progress or the daemon is stopping.`,
      );
    }
    const launch = start()
      .catch((error: unknown) => {
        throw providerError(error);
      })
      .finally(() => {
        this.#launches.delete(id);
        this.#reservations.delete(id);
      });
    this.#launches.set(id, launch);
    return launch;
  }

  async #start(config: Config, id: string, options: LaunchOptions): Promise<LaunchResult | null> {
    const engine = this.engine;
    const loaded = load(engine, id);
    const { project, process } = loaded;
    let { task } = loaded;
    if (options.stage !== undefined && (task.stage !== options.stage || task.automation_held))
      return null;
    const entryId = engine.store.events.stageEntryId(id);
    if (
      options.pausedStage !== undefined &&
      (task.status !== "paused" || task.stage !== options.pausedStage)
    ) {
      throw new FctryError("conflict", `Task ${id} is no longer paused in ${options.pausedStage}.`);
    }
    const resume =
      options.resume === true ||
      options.launcher === "continue" ||
      options.launcher === "core/continue";
    if (!resume || task.status !== "paused") refuseStatus(task);
    const plan = resolveLaunch(engine, config, loaded, {
      forceHerdr: options.herdr,
      automatic: options.stage !== undefined,
    });
    if (!plan) {
      if (options.stage !== undefined) return null;
      throw new FctryError("conflict", "Choose a runtime in Settings → Agents.");
    }
    const { role, stageId, runtime, name } = plan;
    const expected = options.expectedAgent;
    if (expected && (expected.runtime !== runtime || expected.role !== role)) {
      const provider = hostOf(engine)
        .activeRuntimes(project.id)
        .find((item) => item.id === runtime);
      throw new FctryError(
        "conflict",
        `The assignment changed to ${role} on ${provider?.name ?? runtime}. Reopen the action to confirm.`,
      );
    }
    const previous = engine.store.agentRuns.conversation(id, role);
    if (options.runId !== undefined && !engine.store.agentRuns.current(options.runId, id, role)) {
      throw new FctryError(
        "conflict",
        "Only the latest conversation of this role, or a failed start since, can be resumed.",
      );
    }
    const initial = process.stages[0]?.id === task.stage && process.stages[0].driver === "human";
    if (
      initial &&
      forwardTransition(process, task.stage)?.guards.some(
        (guard) => guard === "spec.frozen" || guard === "spec.valid",
      ) &&
      parsedSpec(task)?.ok !== true
    ) {
      throw new FctryError("guard_failed", `${id} needs a valid spec before starting.`);
    }
    const launcherId =
      options.launcher ??
      (task.status === "paused"
        ? "continue"
        : role === "reviewer" && !resume
          ? "review"
          : initial || task.started_at === null
            ? "start"
            : "continue");
    // An action names the exact approved launcher, even when a local launcher shares its id.
    const ref = parseRef(launcherId);
    const owner = ref && engine.store.plugins.get(ref.pluginId);
    const coreLauncher = ref?.pluginId === CORE_PLUGIN_ID;
    const manifest = coreLauncher
      ? await readManifest(engine.corePluginDir)
      : ref && owner && (owner.projectId === null || owner.projectId === project.id)
        ? hostOf(engine).loadedManifest(ref.pluginId)
        : null;
    const launcher = ref
      ? manifest?.launchers?.find((item) => item.id === ref.id)
      : (config.launchers.find((l) => l.id === launcherId) ??
        (await launchersFor(engine, config, project.id)).find((l) => l.id === launcherId));
    if (!launcher) throw new FctryError("not_found", `Launcher ${launcherId} not found`);
    plan.verify();
    const {
      command,
      identity,
      harness,
      launch,
      adapter,
      options: roleOptions,
    } = plan.commandFor(launcher);
    const terminalProvider = runtime === "herdr" ? requireHerdr(engine) : null;
    const terminalClient = terminalProvider?.client(config.herdr.client);
    let active = this.current(id, role);
    if (active && active.run.runtime !== runtime) {
      throw new FctryError(
        "conflict",
        `Stop the existing ${active.run.runtime} agent before switching runtimes.`,
      );
    }
    // A live run keeps the program and configuration it was started with.
    if (active && !engine.store.agentRuns.matches(active.run.id, identity)) {
      throw new FctryError(
        "conflict",
        runtime === "herdr"
          ? "Stop the existing terminal before changing Herdr clients."
          : runtime === "t3"
            ? "Stop the existing T3 Code run before changing its server or model."
            : `Stop the existing ${runtime} agent before changing its command.`,
      );
    }
    let terminal: LiveAgent | null = null;
    if (terminalClient) {
      terminal = await terminalClient.agent(name, this.#shutdown.signal);
      plan.verify();
      if (active && active.run.externalSessionId !== terminal?.pane) {
        active.finish("failed", "The previous terminal is no longer live.");
        active = undefined;
      }
    }
    if (!active && !terminal && options.onlyIfLive) return null;
    if (
      active &&
      (active.run.state === "pausing" || (runtime !== "herdr" && active.run.state !== "idle"))
    ) {
      throw new FctryError(
        "conflict",
        `The ${role} of ${id} is busy. Wait or interrupt its current turn.`,
      );
    }
    if (
      active &&
      task.agent?.runId === active.run.id &&
      options.launcher === undefined &&
      task.status !== "paused"
    ) {
      throw new FctryError(
        "conflict",
        `The ${role} of ${id} is already running. Send a prompt instead.`,
      );
    }
    const currentTask = (submitted = false) => {
      plan.verify();
      if (ref && !coreLauncher && manifest !== hostOf(engine).loadedManifest(ref.pluginId))
        throw new FctryError("conflict", "The launcher plugin changed during launch. Try again.");
      const { task: current, process: effective } = load(engine, id);
      const owner = agentStage(effective, current);
      // A fast first turn can itself call task.start or task.continue before attachment.
      const entered = submitted && current.status === "active" && current.stage === stageId;
      if (
        this.#shutdown.signal.aborted ||
        (current.automation_held && !task.automation_held) ||
        (!entered && engine.store.events.stageEntryId(id) !== entryId) ||
        owner?.id !== stageId ||
        (owner.role ?? "worker") !== role ||
        (!entered && (task.stage !== current.stage || task.status !== current.status))
      ) {
        throw new FctryError("conflict", `Task ${id} changed during launch.`);
      }
      return current;
    };
    this.checkSlot(config, active);
    task = currentTask();
    if (!active && !terminal) {
      this.#reservations.add(id);
      await ensureWorktree(engine, { ...loaded, task }, "system");
      task = currentTask();
    }
    const instruction = firstPrompt(launcher, task, project, runtime, role);
    const cwd = task.worktree_path ?? project.repoPath;
    const cli = cliCommand(engine);
    const thread = runtime === "t3" ? t3Provider(engine) : null;
    const prompt = withSteering(
      thread
        ? thread.formatPrompt({
            prompt: instruction,
            taskId: id,
            projectId: project.id,
            cwd,
            home: engine.home,
            cli,
          })
        : instruction,
      options.steering,
    );
    if (active) {
      if (active.run.cwd !== cwd)
        throw new FctryError("conflict", "The worktree changed. Stop the old run first.");
      if (task.status === "paused") active.afterEventId = engine.store.events.latestId();
      if (terminal && terminalClient && terminalProvider) {
        active.liveHandle();
        if (active.run.state === "idle") this.#reservations.add(id);
        await terminalClient.prompt(name, prompt);
        active.log("prompt", prompt);
        currentTask(true);
        active.attach(
          terminalProvider.terminalHandle(terminalClient, name, { ...terminal, state: "working" }),
        );
      } else {
        await active.send("prompt", prompt);
      }
      return { run: active.run, name, prompt, reused: true, terminal: active.handle?.terminal };
    }
    // Never a conversation of another role, worktree, runtime or command.
    const sessionId =
      resume &&
      previous?.capabilities.resume &&
      previous.cwd === cwd &&
      previous.runtime === runtime &&
      engine.store.agentRuns.matches(previous.id, identity)
        ? previous.externalSessionId
        : null;
    if (options.runId !== undefined && previous?.runtime === "t3" && !sessionId) {
      throw new FctryError(
        "conflict",
        "Cannot resume the original T3 Code thread with this runtime, model or workspace. Check the original thread before starting a new agent.",
      );
    }
    if (options.runId !== undefined && previous?.runtime.startsWith("plugin/") && !sessionId) {
      throw new FctryError(
        "conflict",
        "Cannot resume the original plugin session. Check the provider, role settings and workspace or start a new agent.",
      );
    }
    this.#reservations.delete(id);
    const execution = this.#create(
      task,
      role,
      runtime,
      harness,
      cwd,
      identity,
      terminal ? null : launch,
    );
    if (runtime !== "herdr") execution.update({}, true);
    try {
      const provider =
        plan.registration && "start" in plan.registration
          ? plan.registration
          : adapter
            ? headless[adapter.kind]
            : runtime === "pi" || runtime === "acp"
              ? headless[runtime]
              : null;
      if (!provider) throw new FctryError("conflict", "This agent plugin is unavailable.");
      const handle = await provider.start(
        {
          ...plan.context,
          runId: execution.run.id,
          cli,
          options: roleOptions,
          ...(terminal && { terminal }),
          name,
          command,
          cwd,
          home: engine.home,
          taskId: id,
          label: `${id} ${task.title}`,
          prompt,
          signal: execution.abort.signal,
          beforePrompt: () => {
            execution.abort.signal.throwIfAborted();
            currentTask();
            execution.log("prompt", prompt);
          },
          onResponder: (respond) => {
            execution.startupResponder = respond;
          },
          canFollowUp: () => this.#canFollowUp(execution),
          ...(sessionId === null ? {} : { sessionId }),
        },
        pluginEvents(runtime, (event) => {
          if (
            plan.registration &&
            plan.registration !== hostOf(engine).agentProvider(runtime, project.id)
          )
            return;
          execution.receive(event);
        }),
      );
      try {
        if (runtime.startsWith("plugin/")) checkHandle(handle);
        if (execution.run.endedAt !== null || this.#shutdown.signal.aborted) {
          throw new FctryError("conflict", `Run ${execution.run.id} ended during launch.`);
        }
        currentTask(true);
        execution.attach(handle);
      } catch (error) {
        // A terminal adopted by name was not created by this attempt.
        await discardHandle(handle, this.#shutdown.signal.aborted, terminal !== null);
        throw error;
      }
      return {
        run: execution.run,
        name,
        prompt,
        reused: terminal !== null,
        terminal: handle.terminal,
      };
    } catch (error) {
      if (!(this.#shutdown.signal.aborted && execution.run.t3))
        execution.finish("failed", messageOf(error));
      const failure = providerError(error);
      if (failure instanceof FctryError) throw failure;
      throw new FctryError("conflict", `Cannot start ${runtime}: ${messageOf(failure)}`);
    }
  }

  async releaseProvider(runtime: AgentRuntimeId) {
    const runs = [...this.live.values()].filter((active) => active.run.runtime === runtime);
    await Promise.all(runs.map((active) => active.releaseProvider()));
  }

  /** A pipe cannot be reattached. Never infer a handover or silently replay its last prompt. */
  recover() {
    for (const run of this.engine.store.agentRuns.open()) {
      const active = this.#track(run);
      if (run.runtime === "t3" && run.t3?.endpoint) {
        active.update({
          state: "unknown",
          t3: { ...run.t3, question: undefined, approval: false },
        });
      } else if (run.runtime !== "herdr") {
        active.finish(
          "failed",
          "Daemon restarted without the agent connection. Resume to continue.",
        );
      } else {
        active.update({ state: "unknown" });
      }
    }
  }

  /** Reconnect to the stored server and turn. Never use today's defaults or submit a first prompt. */
  async #recoverT3(active: Execution) {
    const { run } = active;
    const binding = run.t3;
    const provider = t3Provider(this.engine);
    if (!provider) return;
    const project = this.engine.store.projects.get(run.projectId);
    const task = this.engine.store.tasks.get(run.taskId);
    if (
      !binding?.endpoint ||
      !project ||
      !task ||
      (task.worktree_path ?? project.repoPath) !== run.cwd
    ) {
      active.finish("failed", "The original T3 Code workspace changed. Check the original thread.");
      return;
    }
    try {
      const handle = await provider.recover(
        {
          runId: run.id,
          projectId: run.projectId,
          repoPath: project.repoPath,
          role: run.role,
          stage: run.launch?.stage ?? task.stage,
          options: {},
          cli: cliCommand(this.engine),
          command: ["t3"],
          cwd: run.cwd,
          home: this.engine.home,
          name: active.name,
          taskId: run.taskId,
          label: run.title,
          prompt: "",
          signal: active.abort.signal,
          canFollowUp: () => this.#canFollowUp(active),
        },
        binding,
        (event) => {
          if (provider === t3Provider(this.engine)) active.receive(event);
        },
      );
      if (
        this.#shutdown.signal.aborted ||
        active.run.endedAt !== null ||
        provider !== t3Provider(this.engine)
      )
        await handle.disconnect?.();
      else active.attach(handle, task.agent?.runId === run.id);
    } catch (error) {
      if (!this.#shutdown.signal.aborted && provider === t3Provider(this.engine))
        active.finish("failed", messageOf(error));
    }
  }

  /** Reconcile by stable pane id, not just a reusable name. Unknown transport ≠ dead agent. */
  async poll(client: HerdrClient | null, adopt = false) {
    const { signal } = this.#shutdown;
    const closing = () => signal.aborted;
    if (closing()) return;
    const terminalProvider = herdrFor(this.engine);
    if (terminalProvider && client && adopt) {
      // Terminals from before the runtime migration have only the task projection.
      for (const task of this.engine.store.tasks.list()) {
        const agent = task.agent;
        if (!agent?.herdrName || agent.runId !== undefined) continue;
        const role =
          agent.herdrName === herdrAgentName(task.id, "reviewer") ? "reviewer" : "worker";
        if (this.current(task.id, role) || this.#launches.has(task.id)) continue;
        const project = this.engine.store.projects.get(task.project_id);
        if (!project) continue;
        const active = this.#create(
          task,
          role,
          "herdr",
          agent.harness,
          task.worktree_path ?? project.repoPath,
          client === terminalProvider.client("herdr-app") ? "herdr-app" : "herdr",
        );
        active.attach(
          terminalProvider.terminalHandle(client, agent.herdrName, {
            workspace: agent.herdrWorkspace ?? "",
            pane: agent.herdrPane ?? "",
            state: agent.state ?? "unknown",
          }),
        );
      }
    }
    for (const active of this.live.values()) {
      const { run } = active;
      if (this.#launches.has(run.taskId)) continue;
      if (run.runtime === "t3" && !active.handle) {
        await this.#recoverT3(active);
        continue;
      }
      if (run.runtime !== "herdr") {
        active.flush();
        active.update({});
        continue;
      }
      if (!terminalProvider || terminalProvider !== herdrFor(this.engine)) continue;
      const original = terminalProvider.client(
        this.engine.store.agentRuns.matches(run.id, "herdr-app") ? "herdr-app" : "herdr",
      );
      try {
        const terminal = await original.agent(active.name, signal);
        if (closing()) return;
        if (
          active.run !== run ||
          this.#launches.has(run.taskId) ||
          terminalProvider !== herdrFor(this.engine)
        )
          continue;
        if (!terminal || (run.externalSessionId && run.externalSessionId !== terminal.pane)) {
          active.finish("failed", "The terminal is no longer live.");
        } else if (active.handle === null) {
          const attached = this.engine.store.tasks.get(run.taskId)?.agent?.runId === run.id;
          active.attach(terminalProvider.terminalHandle(original, active.name, terminal), attached);
        } else {
          active.observeTerminal(terminal.state);
        }
      } catch (error) {
        if (closing()) return;
        const failure = providerError(error);
        if (!(failure instanceof FctryError && failure.code === "herdr_unavailable")) throw failure;
        if (active.run === run) active.observeTerminal("unknown", false);
      }
    }
  }

  async close() {
    this.#shutdown.abort();
    const stops: Promise<void>[] = [];
    for (const active of this.live.values()) {
      active.flush();
      if (!active.handle) active.abort.abort();
      else if (active.handle.disconnect) stops.push(active.handle.disconnect());
      else if (active.run.runtime !== "herdr") stops.push(active.stop());
    }
    await Promise.all([Promise.allSettled(this.#launches.values()), ...stops]);
  }
}

const managers = new WeakMap<Engine, AgentManager>();
export function managerOf(engine: Engine): AgentManager {
  let manager = managers.get(engine);
  if (!manager) {
    manager = new AgentManager(engine);
    managers.set(engine, manager);
  }
  return manager;
}
