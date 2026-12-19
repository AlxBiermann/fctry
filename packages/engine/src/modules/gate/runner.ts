import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import {
  CHECK_OUTPUT_LINES,
  DEFAULT_GATE_BUDGET_SECONDS,
  FctryError,
  GATE_CONFIG_CHECK_ID,
  PROOFS_CHECK_ID,
  failedCheckIds,
  formatGateReport,
  passingProof,
  type GateCheckConfig,
  type GateCheckOutcome,
  type GateContext,
  type GateCheckState,
  type GateRun,
  type GateTrigger,
  type Project,
  type ProofCriterion,
  type ReportCheck,
  type Task,
} from "@fctry/core";
import { ensureWorktree, escalate, load, settleGate } from "../../flow.ts";
import * as git from "../../git.ts";
import type { Actor, Engine } from "../../types.ts";
import { loadGateConfig } from "./config.ts";
import { LineTail, gateEnv, killGroup, runShell } from "./exec.ts";
import { anyFileMatches } from "./glob.ts";
import { frozenCriteria, runCommandProof } from "./proofs.ts";

export const NO_CHANGED_FILE_REASON = "no changed file matches";
export const NO_CRITERIA_REASON = "task has no proof criteria";
export const PROOFS_FIX =
  "Make the failing criteria pass; attach screenshots and videos with proof_attach.";
/** The line a stale run's unfinished checks get when the daemon stopped during the run. */
export const DAEMON_STOPPED_LINE = "not run: the daemon stopped during the run";

export function budgetLine(seconds: number): string {
  return `not run: gate budget of ${String(seconds)} s exceeded`;
}

/**
 * The task's worktree when it still exists on disk; null otherwise (never created, or removed at
 * a terminal stage or on cancel). A task without one has change key null.
 */
export function liveWorktree(task: Task): string | null {
  return task.worktree_path !== null && existsSync(task.worktree_path) ? task.worktree_path : null;
}

export function requireTask(engine: Engine, id: string): Task {
  const task = engine.store.tasks.get(id);
  if (task === null) throw new FctryError("not_found", `Task ${id} not found`);
  return task;
}

export function requireProject(engine: Engine, id: string): Project {
  const project = engine.store.projects.get(id);
  if (project === null) throw new FctryError("not_found", `Project ${id} not found`);
  return project;
}

/** What a check produced; the runner adds the id and duration. */
type Outcome = Omit<GateCheckState, "id" | "durationMs">;

/** A check of a run before it runs: `exec` returns null when the budget cut it off. */
interface PlannedCheck {
  id: string;
  exec(env: CheckEnv): Promise<Outcome | null>;
}

interface CheckEnv {
  task: Task;
  project: Project;
  cwd: string;
  changeKey: string | null;
  changedFiles: string[];
  env: Record<string, string>;
  deadline: number;
  budgetSeconds: number;
  actor: Actor;
}

interface LiveRun {
  entryId: number;
  /** Resolves with the run id once its row exists; rejects when the run could not start. */
  started: Promise<string>;
  /** Resolves when the run finished (or failed and was recorded as an error). */
  done: Promise<void>;
}

/** The gate of one engine: at most one run per task, and the children it spawned. */
export class GateRuntime {
  readonly engine: Engine;
  private readonly live = new Map<string, LiveRun>();
  readonly children = new Set<ChildProcess>();
  private stopped = false;

  constructor(engine: Engine) {
    this.engine = engine;
  }

  /** The live run of a task, if any. */
  running(taskId: string): LiveRun | undefined {
    return this.live.get(taskId);
  }

  /** Starts a run, or returns the one that is running. */
  async start(taskId: string, trigger: GateTrigger, actor: Actor): Promise<GateRun> {
    let live = this.live.get(taskId);
    const entryId = this.engine.store.events.stageEntryId(taskId);
    if (live === undefined || (trigger === "stage" && live.entryId !== entryId)) {
      // A new visit must not adopt a run still draining from an earlier visit.
      const previous = live;
      const task = requireTask(this.engine, taskId);
      const begun = this.begin(task, trigger, actor, entryId, previous);
      const done = begun
        .then(
          ({ finish }) => finish(),
          // A start failure reaches the callers through `started`.
          () => undefined,
        )
        .catch((error: unknown) => {
          this.recordError(task, error);
        })
        .finally(() => {
          if (this.live.get(taskId) === live) this.live.delete(taskId);
        });
      live = { entryId, started: begun.then(({ runId }) => runId), done };
      this.live.set(taskId, live);
    }
    const runId = await live.started;
    const run = this.engine.store.gateRuns.get(runId);
    if (run === null) throw new FctryError("not_found", `Gate run ${runId} not found`);
    return run;
  }

  /** Kills every running check and stops writing. */
  stop(): void {
    this.stopped = true;
    for (const child of this.children) killGroup(child);
  }

  /** A method, not a field read, so a check after an `await` is not narrowed away. */
  private halted(): boolean {
    return this.stopped;
  }

  /** A pause or shutdown can interrupt delivery of gate.finished to a waiting reviewer. */
  async resumeReview(task: Task): Promise<void> {
    const { store } = this.engine;
    if (store.events.approvalIdHere(task.id) === null) return;
    const latest = store.gateRuns.latest(task.id);
    if (latest?.green != null) await settleGate(this.engine, task.id, latest.id);
  }

  /** Close abandoned runs, restart active validation and settle interrupted review reruns. */
  async recover(isSystemStage: (task: Task) => boolean): Promise<void> {
    for (const task of this.engine.store.tasks.list({ status: ["active", "paused"] })) {
      if (this.live.has(task.id)) continue;
      const stale = this.engine.store.gateRuns.running(task.id);
      if (stale !== null) {
        const checks = stale.checks.map((check) =>
          check.status === "run" || check.status === "wait"
            ? { ...check, status: "fail" as const, lines: [DAEMON_STOPPED_LINE] }
            : check,
        );
        this.engine.store.gateRuns.update(stale.id, {
          checks,
          green: false,
          finishedAt: new Date().toISOString(),
          report: formatGateReport(checks as ReportCheck[]),
        });
      }
      if (task.status !== "active" || task.automation_held) continue;
      if (isSystemStage(task)) {
        this.startDetached(task);
        continue;
      }
      try {
        await this.resumeReview(task);
      } catch (error) {
        this.recordError(task, error);
      }
    }
  }

  /** Starts a stage-triggered run without awaiting it; a failure to start goes to `errors`. */
  startDetached(task: Task): void {
    const { store } = this.engine;
    const entry = store.events.stageEntryId(task.id);
    this.start(task.id, "stage", "system").catch((error: unknown) => {
      if (this.halted() || store.events.stageEntryId(task.id) !== entry) return;
      const current = store.tasks.get(task.id);
      if (current?.status !== "active" || current.automation_held) return;
      this.recordError(task, error);
      const message = error instanceof Error ? error.message : String(error);
      store.transaction(() =>
        escalate(this.engine, current, `Gate could not start: ${message}`, "system"),
      );
    });
  }

  /** Writes a gate failure the run could not report itself to `errors`. */
  recordError(task: Task, error: unknown): void {
    if (this.stopped) return;
    const message = error instanceof Error ? error.message : String(error);
    const detail = error instanceof Error ? (error.stack ?? null) : null;
    this.engine.store.transaction(() => {
      const row = this.engine.store.errors.insert({
        projectId: task.project_id,
        taskId: task.id,
        source: "gate",
        message,
        detail,
      });
      this.engine.emit({
        projectId: task.project_id,
        taskId: task.id,
        type: "error.reported",
        actor: "system",
        data: { errorId: row.id, source: "gate", message },
      });
    });
  }

  /** Inserts the run row and `gate.started`; `finish` then runs the checks. */
  private async begin(
    task: Task,
    trigger: GateTrigger,
    actor: Actor,
    entryId: number,
    previous: LiveRun | undefined,
  ): Promise<{ runId: string; finish: () => Promise<void> }> {
    const { engine } = this;
    const { store } = engine;
    const checkEntry = () => {
      if (this.halted() || store.events.stageEntryId(task.id) !== entryId) {
        throw new FctryError("conflict", `Task ${task.id} moved before the gate started.`);
      }
    };
    if (previous !== undefined) {
      await previous.done;
      checkEntry();
    }
    const project = requireProject(engine, task.project_id);
    if (trigger === "stage" && previous !== undefined) task = requireTask(engine, task.id);
    if (trigger === "stage" && liveWorktree(task) === null) {
      const loaded = load(engine, task.id);
      if (loaded.process.worktree !== "none") {
        await ensureWorktree(engine, loaded, actor);
        checkEntry();
        task = requireTask(engine, task.id);
        if (liveWorktree(task) === null) {
          throw new FctryError("conflict", "Register a worktree before running this stage.");
        }
      }
    }
    const config = await loadGateConfig(project);
    checkEntry();
    const worktree = liveWorktree(task);
    if (trigger === "stage" && task.worktree_path !== null && worktree === null) {
      throw new FctryError("conflict", "The task worktree is no longer available.");
    }
    const baseRef = task.base_ref ?? project.defaultBranch;
    const [changeKey, changedFiles, head] =
      worktree === null
        ? [null, [], null]
        : await Promise.all([
            git.changeKey(worktree, baseRef),
            git.changedFiles(worktree, baseRef),
            git.head(worktree),
          ]);

    checkEntry();
    const planned = this.plan(project.id, config.problems, config.config?.checks ?? []);
    const budgetSeconds = config.config?.budgetSeconds ?? DEFAULT_GATE_BUDGET_SECONDS;
    const states: GateCheckState[] = planned.map((check) => ({
      id: check.id,
      status: "wait",
      lines: [],
      fix: null,
      reason: null,
      durationMs: null,
    }));
    const run = store.transaction(() => {
      // Criteria may change until the run row exists (proofs stay editable without it): judge the
      // spec as it is when the run starts, never the one read before the awaits above.
      task = requireTask(engine, task.id);
      const row = store.gateRuns.insert({
        taskId: task.id,
        trigger,
        finishedAt: null,
        changeKey,
        head,
        configSha: config.sha,
        green: null,
        checks: states,
        report: null,
      });
      engine.emit({
        projectId: task.project_id,
        taskId: task.id,
        type: "gate.started",
        actor,
        data: { runId: row.id, trigger, checks: planned.map((check) => check.id) },
      });
      return row;
    });
    const checkEnv: CheckEnv = {
      task,
      project,
      cwd: worktree ?? project.repoPath,
      changeKey,
      changedFiles,
      env: gateEnv(task.id),
      deadline: Date.now() + budgetSeconds * 1000,
      budgetSeconds,
      actor,
    };
    return { runId: run.id, finish: () => this.runChecks(run.id, planned, states, checkEnv) };
  }

  /** Runs the planned checks in order, then writes the report and `gate.finished`. */
  private async runChecks(
    runId: string,
    planned: PlannedCheck[],
    states: GateCheckState[],
    checkEnv: CheckEnv,
  ): Promise<void> {
    const { engine } = this;
    const { store } = engine;
    const { task, actor, budgetSeconds } = checkEnv;
    for (const [index, check] of planned.entries()) {
      if (this.halted()) return;
      const began = Date.now();
      let outcome: Outcome | null = null;
      if (began < checkEnv.deadline) {
        states[index] = {
          id: check.id,
          status: "run",
          lines: [],
          fix: null,
          reason: null,
          durationMs: null,
        };
        store.gateRuns.update(runId, { checks: states });
        outcome = await check.exec(checkEnv);
      }
      if (this.halted()) return;
      const state: GateCheckState = {
        id: check.id,
        ...(outcome ?? {
          status: "fail",
          lines: [budgetLine(budgetSeconds)],
          fix: null,
          reason: null,
        }),
        durationMs: Date.now() - began,
      };
      states[index] = state;
      store.transaction(() => {
        store.gateRuns.update(runId, { checks: states });
        engine.emit({
          projectId: task.project_id,
          taskId: task.id,
          type: "gate.check_finished",
          actor,
          data: { runId, check: state },
        });
      });
    }

    const finished = states as ReportCheck[];
    const failed = failedCheckIds(finished);
    store.transaction(() => {
      store.gateRuns.update(runId, {
        checks: states,
        green: failed.length === 0,
        finishedAt: new Date().toISOString(),
        report: formatGateReport(finished),
      });
      engine.emit({
        projectId: task.project_id,
        taskId: task.id,
        type: "gate.finished",
        actor,
        data: { runId, green: failed.length === 0, failed },
      });
    });
  }

  /**
   * The checks of a run in order: project checks (or the single failed `gate-config` check of an
   * invalid file), plugin checks as the registry lists them, then `proofs`.
   */
  private plan(
    projectId: string,
    problems: string[],
    projectChecks: GateCheckConfig[],
  ): PlannedCheck[] {
    if (problems.length > 0) {
      return [
        {
          id: GATE_CONFIG_CHECK_ID,
          exec: () => Promise.resolve({ status: "fail", lines: problems, fix: null, reason: null }),
        },
      ];
    }
    return [
      ...projectChecks.map((config) => ({
        id: config.id,
        exec: (env: CheckEnv) => this.commandCheck(config, env),
      })),
      ...this.engine.gateChecks.list(projectId).map((registered) => ({
        id: registered.id,
        exec: (env: CheckEnv) =>
          registered.kind === "command"
            ? this.commandCheck(registered.config, env)
            : this.functionCheck((ctx) => registered.run(ctx), env),
      })),
      { id: PROOFS_CHECK_ID, exec: (env: CheckEnv) => this.proofsCheck(env) },
    ];
  }

  private async commandCheck(config: GateCheckConfig, env: CheckEnv): Promise<Outcome | null> {
    const fix = config.fix ?? null;
    if (config.files !== undefined && !anyFileMatches(config.files, env.changedFiles)) {
      return { status: "skip", lines: [], fix, reason: NO_CHANGED_FILE_REASON };
    }
    const tail = new LineTail(CHECK_OUTPUT_LINES);
    const result = await runShell(config.run, {
      cwd: env.cwd,
      env: env.env,
      deadline: env.deadline,
      children: this.children,
      onOutput: (chunk) => {
        tail.push(chunk);
      },
    });
    if (result.timedOut) return null;
    return result.code === 0
      ? { status: "pass", lines: [], fix, reason: null }
      : { status: "fail", lines: tail.lines(), fix, reason: null };
  }

  private async functionCheck(
    run: (ctx: GateContext) => Promise<GateCheckOutcome>,
    env: CheckEnv,
  ): Promise<Outcome | null> {
    const controller = new AbortController();
    const cancelTimer = new AbortController();
    const timeout = delay(Math.max(0, env.deadline - Date.now()), null, {
      signal: cancelTimer.signal,
    }).then(
      () => {
        controller.abort();
        return null;
      },
      () => null,
    );
    const ctx: GateContext = {
      task: env.task,
      project: env.project,
      cwd: env.cwd,
      changeKey: env.changeKey,
      changedFiles: env.changedFiles,
      env: env.env,
      signal: controller.signal,
    };
    const outcome = Promise.resolve()
      .then(() => run(ctx))
      .then(
        (result): Outcome => ({
          status: result.status,
          lines: result.lines.slice(-CHECK_OUTPUT_LINES),
          fix: result.fix ?? null,
          reason: null,
        }),
        (error: unknown): Outcome => ({
          status: "fail",
          lines: [error instanceof Error ? error.message : String(error)],
          fix: null,
          reason: null,
        }),
      );
    try {
      return await Promise.race([outcome, timeout]);
    } finally {
      cancelTimer.abort();
    }
  }

  /**
   * Built-in `proofs`: runs every frozen command criterion and checks that every visual criterion
   * has a proof of its kind at the current change key.
   */
  private async proofsCheck(env: CheckEnv): Promise<Outcome | null> {
    let criteria: ProofCriterion[];
    try {
      criteria = frozenCriteria(env.task);
    } catch (error) {
      if (!(error instanceof FctryError) || error.code !== "conflict") throw error;
      return {
        status: "fail",
        lines: [error.message, ...(error.reasons ?? [])].slice(0, CHECK_OUTPUT_LINES),
        fix: "Correct the frozen spec and run the gate again.",
        reason: null,
      };
    }
    if (criteria.length === 0) {
      return { status: "skip", lines: [], fix: null, reason: NO_CRITERIA_REASON };
    }
    const lines: string[] = [];
    const attached = this.engine.store.proofs.listByTask(env.task.id);
    for (const criterion of criteria) {
      if (criterion.kind !== "command") {
        if (!passingProof(criterion, attached, env.changeKey)) {
          lines.push(`${criterion.id} has no ${criterion.kind} at the current change`);
        }
        continue;
      }
      const result = await runCommandProof(
        this.engine,
        env.task,
        criterion,
        env.changeKey,
        env.actor,
        { cwd: env.cwd, env: env.env, deadline: env.deadline, children: this.children },
      );
      if (result.timedOut) return null;
      // The transcript path is per proof id, so it stays out of the report: two identical red
      // runs must give the same report (`Gate report did not change between rounds`).
      if (result.failure !== null) lines.push(result.failure);
    }
    return lines.length === 0
      ? { status: "pass", lines: [], fix: null, reason: null }
      : { status: "fail", lines: lines.slice(-CHECK_OUTPUT_LINES), fix: PROOFS_FIX, reason: null };
  }
}
