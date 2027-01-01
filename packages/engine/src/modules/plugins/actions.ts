import { spawn } from "node:child_process";
import {
  CORE_PLUGIN_ID,
  FctryError,
  PLUGIN_ACTION_TIMEOUT_MS,
  isHuman,
  placementOf,
} from "@fctry/core";
import type {
  Actor,
  CommandParsedInput,
  PluginAction,
  PluginActionResult,
  Project,
  Task,
} from "@fctry/core";
import { z } from "zod";
import { readManifest } from "../../process-loader.ts";
import type { Engine } from "../../types.ts";
import { ACTION_FAILED_OPEN, runHerdrAction } from "../herdr/actions.ts";
import { isDirectory, lastLines } from "./files.ts";
import { killGroup } from "./host.ts";
import { hostOf } from "./index.ts";

/** How many output lines an action result keeps. */
const ACTION_LINES = 40;

/** Wraps `value` in single quotes for a POSIX shell, so it stays one literal word. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

const PLACEHOLDER = /\{([a-z]+\.[a-zA-Z]+)\}/g;

/**
 * `template` with every `{task.id}`-style placeholder replaced by its value, passed through
 * `quote`. A placeholder without a value refuses with `invalid_input` on `field`.
 */
export function renderTemplate(
  template: string,
  values: Readonly<Record<string, string | null>>,
  field: string,
  quote: (value: string) => string = (value) => value,
): string {
  const missing: string[] = [];
  const rendered = template.replace(PLACEHOLDER, (whole, key: string) => {
    const value = values[key];
    if (value === undefined || value === null) {
      missing.push(whole);
      return whole;
    }
    return quote(value);
  });
  if (missing.length > 0) {
    throw new FctryError(
      "invalid_input",
      missing.map((placeholder) => `${field}: unresolved placeholder ${placeholder}`).join("\n"),
    );
  }
  return rendered;
}

const inputPrSchema = z.object({
  pr: z.object({ number: z.int().positive(), url: z.string() }).partial(),
});

/** The pull request of a task: the reported one, else the one its input names. */
function taskPr(task: Task): { number: number | null; url: string | null } {
  if (task.pr !== null) return { number: task.pr.number, url: task.pr.url };
  const parsed = inputPrSchema.safeParse(task.input);
  if (!parsed.success) return { number: null, url: null };
  return { number: parsed.data.pr.number ?? null, url: parsed.data.pr.url ?? null };
}

/** The values a template may use for a task. */
export function templateValues(task: Task, project: Project): Record<string, string | null> {
  const pr = taskPr(task);
  return {
    "task.id": task.id,
    "task.title": task.title,
    "task.branch": task.branch,
    "task.worktree": task.worktree_path,
    "project.id": project.id,
    "project.repoPath": project.repoPath,
    "pr.number": pr.number === null ? null : String(pr.number),
    "pr.url": pr.url,
  };
}

interface Outcome {
  exitCode: number | null;
  lines: string[];
  message: string | null;
}

/** What the command of a `via: "command"` action returns. */
const commandOutcomeSchema = z.object({
  ok: z.boolean(),
  /** Why it did not happen, one sentence; shown as the action's error. */
  message: z.string().optional(),
  lines: z.array(z.string()).optional(),
});

/**
 * Calls the plugin command a `via: "command"` action names, as `actor`, with `{ id }` of the task
 * or, for a board action, `{ project? }`.
 */
async function runCommand(
  engine: Engine,
  actor: Actor,
  action: PluginAction,
  input: { id: string } | { project?: string },
): Promise<Outcome> {
  if (engine.commands.get(action.run) === null) {
    throw new FctryError(
      "conflict",
      `${action.title} is not available: the command ${action.run} is not registered.`,
    );
  }
  const parsed = commandOutcomeSchema.safeParse(await engine.invoke(action.run, input, actor));
  if (!parsed.success) {
    throw new FctryError("plugin_error", `${action.run} did not return { ok, message?, lines? }`);
  }
  const { ok, lines = [] } = parsed.data;
  if (ok) return { exitCode: 0, lines: lines.slice(-ACTION_LINES), message: null };
  const message = parsed.data.message ?? `${action.title} failed.`;
  return { exitCode: 1, lines: [message, ...lines].slice(0, ACTION_LINES), message };
}

/** Runs `command` through the shell in `cwd`, stopped after 120 s. */
function runDaemon(command: string, cwd: string): Promise<Outcome> {
  const { promise, resolve } = Promise.withResolvers<Outcome>();
  const child = spawn(command, {
    shell: true,
    cwd,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let output = "";
  const collect = (chunk: Buffer) => {
    output = (output + chunk.toString("utf8")).slice(-65_536);
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    killGroup(child);
  }, PLUGIN_ACTION_TIMEOUT_MS);
  child.on("error", (error) => {
    clearTimeout(timer);
    resolve({ exitCode: null, lines: [error.message], message: "The command could not start." });
  });
  child.on("close", (code) => {
    clearTimeout(timer);
    const lines = lastLines(output, ACTION_LINES);
    if (timedOut) {
      resolve({
        exitCode: null,
        lines,
        message: `The command did not finish within ${String(PLUGIN_ACTION_TIMEOUT_MS / 1000)} s and was stopped.`,
      });
    } else {
      resolve({
        exitCode: code,
        lines,
        message: code === 0 ? null : `The command failed with exit code ${String(code)}.`,
      });
    }
  });
  return promise;
}

export type ActionInput = CommandParsedInput<"plugin.action">;

/**
 * `plugin.action`: renders the action's command for the task, runs it in the daemon or through
 * herdr, stores the result as a `task.note`, and reports the pull request state on success. The
 * action is the one of the approved, loaded manifest.
 */
export async function runAction(
  engine: Engine,
  actor: Actor,
  input: ActionInput,
): Promise<PluginActionResult> {
  if (!isHuman(actor)) {
    throw new FctryError("forbidden_actor", "Only a human can run plugin.action.");
  }
  const record = engine.store.plugins.get(input.plugin);
  if (record === null) throw new FctryError("not_found", `Plugin ${input.plugin} not found`);
  if (record.id !== CORE_PLUGIN_ID && !(record.enabled && record.state === "enabled")) {
    throw new FctryError("conflict", `Plugin ${record.id} is not enabled. Enable it first.`);
  }
  // A plugin's actions come from the manifest it was approved and loaded with, never from a
  // manifest changed on disk since.
  const manifest =
    record.id === CORE_PLUGIN_ID
      ? await readManifest(engine.corePluginDir)
      : hostOf(engine).loadedManifest(record.id);
  if (manifest === null) {
    throw new FctryError("conflict", `Plugin ${record.id} is not enabled. Enable it first.`);
  }
  const action = manifest.actions?.find((candidate) => candidate.id === input.action);
  if (action === undefined) {
    throw new FctryError("not_found", `Plugin ${record.id} has no action ${input.action}`);
  }
  if (
    action.via !== "agent" &&
    (input.steering !== undefined || input.expectedAgent !== undefined)
  ) {
    throw new FctryError(
      "invalid_input",
      "Only an agent action accepts launch instructions or a role confirmation.",
    );
  }
  if (placementOf(action).includes("board")) {
    if (input.task !== undefined) {
      throw new FctryError(
        "invalid_input",
        `task: ${action.title} is a board action and runs without a task.`,
      );
    }
    if (input.project !== undefined && engine.store.projects.get(input.project) === null) {
      throw new FctryError("not_found", `Project ${input.project} not found`);
    }
    if (record.projectId !== null && input.project !== record.projectId) {
      throw new FctryError(
        "conflict",
        `${action.title} applies to the board of project ${record.projectId} only.`,
      );
    }
    const outcome = await runCommand(
      engine,
      actor,
      action,
      input.project === undefined ? {} : { project: input.project },
    );
    return {
      plugin: record.id,
      action: action.id,
      via: action.via,
      exitCode: outcome.exitCode,
      lines: outcome.lines,
      message: outcome.message,
    };
  }
  if (input.project !== undefined) {
    throw new FctryError("invalid_input", "project: only a board action takes a project.");
  }
  if (input.task === undefined) {
    throw new FctryError(
      "invalid_input",
      `task: ${action.title} runs on a task. Pass the task id.`,
    );
  }
  const task = engine.store.tasks.get(input.task);
  if (task === null) throw new FctryError("not_found", `Task ${input.task} not found`);
  const project = engine.store.projects.get(task.project_id);
  if (project === null) throw new FctryError("not_found", `Project ${task.project_id} not found`);
  if (
    (record.projectId !== null && record.projectId !== task.project_id) ||
    action.appliesTo.process !== task.process_id ||
    (action.appliesTo.stages !== undefined && !action.appliesTo.stages.includes(task.stage))
  ) {
    throw new FctryError(
      "conflict",
      `${action.title} does not apply to ${task.id} in stage ${task.stage}.`,
    );
  }
  if (action.via === "agent") {
    // Keep the initiating human actor. No plugin gets permission to invoke agent.start itself.
    await engine.invoke(
      "agent.start",
      {
        id: task.id,
        launcher: `${record.id}/${action.run}`,
        ...(input.steering && { steering: input.steering }),
        ...(input.expectedAgent && { expectedAgent: input.expectedAgent }),
      },
      actor,
    );
    return {
      plugin: record.id,
      action: action.id,
      via: action.via,
      exitCode: 0,
      lines: [`Sent ${action.title} to the agent for ${task.id}.`],
      message: null,
    };
  }
  let outcome: Outcome;
  if (action.via === "command") {
    outcome = await runCommand(engine, actor, action, { id: task.id });
  } else {
    const command = renderTemplate(action.run, templateValues(task, project), "run", shellQuote);
    if (action.via === "daemon") {
      const cwd =
        task.worktree_path !== null && (await isDirectory(task.worktree_path))
          ? task.worktree_path
          : project.repoPath;
      outcome = await runDaemon(command, cwd);
    } else {
      const result = await runHerdrAction(engine, {
        cwd: project.repoPath,
        taskId: task.id,
        command,
      });
      outcome = {
        exitCode: result.exitCode,
        lines: result.lines.slice(-ACTION_LINES),
        message:
          result.exitCode === 0
            ? null
            : result.workspaceOpen
              ? ACTION_FAILED_OPEN
              : result.exitCode === null
                ? `The command did not finish within ${String(PLUGIN_ACTION_TIMEOUT_MS / 1000)} s.`
                : `The command failed with exit code ${String(result.exitCode)}.`,
      };
    }
  }

  const exitText =
    outcome.exitCode === null ? "no exit code" : `exit code ${String(outcome.exitCode)}`;
  engine.store.transaction(() => {
    engine.emit({
      projectId: task.project_id,
      taskId: task.id,
      type: "task.note",
      actor,
      data: {
        text: [
          `${action.title} (${record.id}/${action.id}) finished with ${exitText}.`,
          ...outcome.lines,
        ].join("\n"),
      },
    });
  });

  const prState = action.onSuccess?.prState;
  if (outcome.exitCode === 0 && prState !== undefined) {
    const pr = taskPr(task);
    if (pr.number !== null && pr.url !== null) {
      await engine.invoke(
        "pr.set",
        { id: task.id, number: pr.number, url: pr.url, state: prState },
        actor,
      );
    }
  }
  return {
    plugin: record.id,
    action: action.id,
    via: action.via,
    exitCode: outcome.exitCode,
    lines: outcome.lines,
    message: outcome.message,
  };
}
