import {
  DEFAULT_GATE_BUDGET_SECONDS,
  FctryError,
  GATE_CONFIG_PATH,
  MAX_WAIT_MS,
  stageOf,
  type CommandParsedInput,
  type GateConfigView,
  type GateView,
  type ProofList,
  type Task,
} from "@fctry/core";
import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { settleGate } from "../../flow.ts";
import * as git from "../../git.ts";
import type { Engine, EngineModule } from "../../types.ts";
import { loadGateConfig } from "./config.ts";
import { gateEnv } from "./exec.ts";
import { attachProof, frozenCriteria, runCommandProof } from "./proofs.ts";
import { GateRuntime, liveWorktree, requireProject, requireTask } from "./runner.ts";

/** One runtime per engine, so tests and HMR reloads never share runs. */
const runtimes = new WeakMap<Engine, GateRuntime>();
const allRuntimes = new Set<GateRuntime>();

function runtimeOf(engine: Engine): GateRuntime {
  let runtime = runtimes.get(engine);
  if (runtime === undefined) {
    runtime = new GateRuntime(engine);
    runtimes.set(engine, runtime);
    allRuntimes.add(runtime);
  }
  return runtime;
}

function isSystemStage(engine: Engine, task: Task): boolean {
  const process = engine.processes.effective(task.project_id, task.process_id);
  return stageOf(process, task.stage)?.driver === "system";
}

/** The task's change key now: null when its worktree is gone or was never created. */
function currentChangeKey(engine: Engine, task: Task): Promise<string | null> {
  const baseRef = task.base_ref ?? requireProject(engine, task.project_id).defaultBranch;
  return git.changeKey(liveWorktree(task), baseRef);
}

async function gateConfig(engine: Engine, id: string): Promise<GateConfigView> {
  const { scope, path, exists, config, problems } = await loadGateConfig(
    requireProject(engine, id),
  );
  return { scope, path, exists, config, problems };
}

export const gateModule: EngineModule = {
  name: "gate",
  handlers: {
    "gate.run": (input, { engine, actor }) => {
      const { id } = input as CommandParsedInput<"gate.run">;
      return runtimeOf(engine).start(id, "command", actor);
    },

    "gate.get": async (input, { engine }): Promise<GateView> => {
      const { id, run: runId, wait } = input as CommandParsedInput<"gate.get">;
      requireTask(engine, id);
      const live = runtimeOf(engine).running(id);
      if (wait === true && live !== undefined) {
        const cancelTimer = new AbortController();
        const timeout = delay(MAX_WAIT_MS, undefined, { signal: cancelTimer.signal }).catch(
          () => undefined,
        );
        await Promise.race([live.done, timeout]);
        cancelTimer.abort();
      }
      const runs = engine.store.gateRuns.listByTask(id);
      const run =
        runId === undefined ? (runs[0] ?? null) : (runs.find((r) => r.id === runId) ?? null);
      if (runId !== undefined && run === null) {
        throw new FctryError("not_found", `Gate run ${runId} not found for ${id}`);
      }
      return {
        run,
        history: runs.map((r) => ({
          id: r.id,
          trigger: r.trigger,
          startedAt: r.startedAt,
          finishedAt: r.finishedAt,
          green: r.green,
          failed: r.checks.filter((check) => check.status === "fail").map((check) => check.id),
        })),
      };
    },

    "gate.config": (input, { engine }) => {
      const { project } = input as CommandParsedInput<"gate.config">;
      return gateConfig(engine, project);
    },

    "gate.init": async (input, { engine }) => {
      const { project: id, scope, config } = input as CommandParsedInput<"gate.init">;
      const project = requireProject(engine, id);
      const path = join(project.repoPath, GATE_CONFIG_PATH);
      // Do not yield between checking both scopes and creating the gate.
      if (
        project.settings.gate !== undefined ||
        lstatSync(path, { throwIfNoEntry: false }) !== undefined
      ) {
        throw new FctryError(
          "conflict",
          `Project ${id} already has a gate. See fctry gate config ${id}.`,
        );
      }
      if (scope === "user") {
        engine.store.projects.update(id, { settings: { ...project.settings, gate: config } });
      } else {
        const dir = dirname(path);
        const entry = lstatSync(dir, { throwIfNoEntry: false });
        if (entry === undefined) mkdirSync(dir);
        else if (!entry.isDirectory()) {
          throw new FctryError("conflict", `${dir} must be a directory, not a file or link.`);
        }
        writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { flag: "wx" });
      }
      return gateConfig(engine, id);
    },

    "proof.run": async (input, { engine, actor }) => {
      const { id, criterion: criterionId } = input as CommandParsedInput<"proof.run">;
      const task = requireTask(engine, id);
      const project = requireProject(engine, task.project_id);
      const criterion = frozenCriteria(task).find((c) => c.id === criterionId);
      if (criterion?.kind !== "command") {
        throw new FctryError(
          "invalid_input",
          `criterion: ${criterionId} is not a command criterion of the frozen spec`,
        );
      }
      const config = await loadGateConfig(project);
      const budgetSeconds = config.config?.budgetSeconds ?? DEFAULT_GATE_BUDGET_SECONDS;
      const result = await runCommandProof(
        engine,
        task,
        criterion,
        await currentChangeKey(engine, task),
        actor,
        {
          cwd: liveWorktree(task) ?? project.repoPath,
          env: gateEnv(task.id),
          deadline: Date.now() + budgetSeconds * 1000,
          children: runtimeOf(engine).children,
        },
      );
      return result.proof;
    },

    "proof.attach": async (input, { engine, actor }) => {
      const { id, path, ...rest } = input as CommandParsedInput<"proof.attach">;
      const task = requireTask(engine, id);
      // A relative path names a file in the task's worktree, else in the repository.
      const base = liveWorktree(task) ?? requireProject(engine, task.project_id).repoPath;
      const changeKey = await currentChangeKey(engine, task);
      return attachProof(engine, task, { ...rest, path: resolve(base, path) }, changeKey, actor);
    },

    "proof.list": async (input, { engine }): Promise<ProofList> => {
      const { id } = input as CommandParsedInput<"proof.list">;
      const task = requireTask(engine, id);
      return {
        criteria: frozenCriteria(task),
        proofs: engine.store.proofs.listByTask(id),
        changeKey: await currentChangeKey(engine, task),
      };
    },
  },

  start(engine) {
    const runtime = runtimeOf(engine);
    runtime.recover((task) => isSystemStage(engine, task));
  },

  stop() {
    for (const runtime of allRuntimes) {
      runtime.stop();
      runtimes.delete(runtime.engine);
    }
    allRuntimes.clear();
  },

  async onEvent(event, engine) {
    if (event.taskId === null) return;
    const task = engine.store.tasks.get(event.taskId);
    if (task?.status !== "active" || task.automation_held) return;
    // Overrides publish both lifecycle events and a decision. Only the decision may dispatch.
    if (event.type === "task.stage_changed" || event.type === "task.overridden") {
      if (
        event.type === "task.stage_changed" ? event.data.override : event.data.mode !== "continue"
      )
        return;
      if (engine.store.events.stageEntryId(task.id) !== event.id || !isSystemStage(engine, task))
        return;
      runtimeOf(engine).startDetached(task);
      return;
    }
    const resumes =
      (event.type === "task.continued" && !event.data.override) ||
      event.type === "task.reopened" ||
      event.type === "task.resolved";
    if (!resumes || !isSystemStage(engine, task)) return;
    const runtime = runtimeOf(engine);
    const entryId = engine.store.events.stageEntryId(task.id);
    if (entryId > event.id || runtime.running(task.id)?.entryId === entryId) return;
    // Only settle a gate that ran during this visit and finished while the task was paused.
    const latest = engine.store.gateRuns.latest(task.id);
    if (
      event.type === "task.continued" &&
      latest?.green != null &&
      latest.changeKey !== null &&
      engine.store.events.gateStartedHere(task.id, latest.id) &&
      latest.changeKey === (await currentChangeKey(engine, task))
    ) {
      await settleGate(engine, task.id, latest.id);
      return;
    }
    if (engine.store.events.stageEntryId(task.id) === entryId) runtime.startDetached(task);
  },
};
