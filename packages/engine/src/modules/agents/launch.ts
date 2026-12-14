import { createHash } from "node:crypto";
import { basename } from "node:path";
import {
  CORE_PLUGIN_ID,
  DEFAULT_LAUNCHERS,
  FctryError,
  agentStage,
  harnessArgv,
  herdrAgentName,
  resolveAgents,
  runtimeCommand,
  runtimeFor,
} from "@fctry/core";
import type { AgentRuntimeId, Config, Launcher, Project, SessionRole, Task } from "@fctry/core";
import type { Loaded } from "../../flow.ts";
import { readManifest } from "../../process-loader.ts";
import type { Engine } from "../../types.ts";
import { hostOf } from "../plugins/index.ts";

/**
 * The launchers of `config.json`, then those of the core plugin and the loaded plugins of the
 * project; a plugin's come from the manifest it was approved and loaded with.
 */
export async function launchersFor(
  engine: Engine,
  config: Config,
  projectId: string,
): Promise<Launcher[]> {
  const launchers = [...config.launchers];
  try {
    launchers.push(...((await readManifest(engine.corePluginDir)).launchers ?? []));
  } catch {
    // A broken core manifest offers no launchers; the engine reports it at start.
  }
  const host = hostOf(engine);
  for (const plugin of engine.store.plugins.list()) {
    if (plugin.id === CORE_PLUGIN_ID) continue;
    if (plugin.projectId !== null && plugin.projectId !== projectId) continue;
    launchers.push(...(host.loadedManifest(plugin.id)?.launchers ?? []));
  }
  return launchers;
}

/** A launcher prompt with its `{task.id}`-style placeholders filled; `invalid_input` when one has no value. */
export function renderPrompt(template: string, task: Task, project: Project): string {
  const values = new Map<string, string | null>([
    ["task.id", task.id],
    ["task.title", task.title],
    ["task.branch", task.branch],
    ["task.worktree", task.worktree_path],
    ["project.id", project.id],
    ["project.repoPath", project.repoPath],
    ["pr.number", task.pr === null ? null : String(task.pr.number)],
    ["pr.url", task.pr?.url ?? null],
  ]);
  return template.replaceAll(/\{([^{}\s]+)\}/g, (match, key: string) => {
    const value = values.get(key);
    if (value === undefined || value === null) {
      throw new FctryError(
        "invalid_input",
        `Placeholder ${match} has no value for task ${task.id}`,
      );
    }
    return value;
  });
}

export function nameOf(taskId: string, role: SessionRole, runtime: AgentRuntimeId): string {
  return runtime === "herdr" ? herdrAgentName(taskId, role) : `${runtime}:${taskId}:${role}`;
}

/** Only display named model options of known programs. Never save the command or its other flags. */
function launchOptions(command: readonly string[], program: string) {
  const options: { model?: string; effort?: string } = {};
  if (!["claude", "codex", "pi", "omp"].includes(program)) return options;
  for (let i = 1; i < command.length; i++) {
    const arg = command[i];
    if (!arg || arg === "--") break;
    const eq = arg.indexOf("=");
    const flag = eq < 0 ? arg : arg.slice(0, eq);
    const value = eq < 0 ? command[i + 1] : arg.slice(eq + 1);
    if (!value?.trim() || value.startsWith("-")) continue;
    if (flag === "--model" || (flag === "-m" && program === "codex")) options.model = value;
    else if (flag === "--effort" || flag === "--thinking") options.effort = value;
    else if (program === "codex" && (flag === "-c" || flag === "--config")) {
      const effort = /^model_reasoning_effort\s*=\s*["']?([\w-]+)["']?$/.exec(value)?.[1];
      if (effort) options.effort = effort;
    }
  }
  return options;
}

export function resolveLaunch(
  config: Config,
  { task, project, process }: Loaded,
  forceHerdr = false,
) {
  const stage = agentStage(process, task);
  if (stage === null) {
    throw new FctryError("conflict", `No agent works ${task.id} in ${task.stage}.`);
  }
  const role = stage.role ?? "worker";
  const agents = resolveAgents(config.agents, project.settings.agents, task.process_id);
  const choice = forceHerdr
    ? { kind: "herdr" as const }
    : runtimeFor(agents, role, config.herdr.enabled);
  if (choice === null) return null;
  const runtime = choice.kind;
  return {
    role,
    stageId: stage.id,
    runtime,
    name: nameOf(task.id, role, runtime),
    commandFor(launcher: Launcher) {
      const harness = harnessArgv(launcher.harness ?? agents.harness[role] ?? project.harness);
      const adapter = runtimeCommand(choice);
      const command = adapter === null ? harness : harnessArgv(adapter);
      // Persist a fingerprint, not arguments which may contain secrets.
      const identity =
        runtime === "herdr"
          ? config.herdr.client
          : createHash("sha256")
              .update(JSON.stringify([runtime, command]))
              .digest("hex");
      const program = basename(command[0]);
      const label =
        runtime === "pi"
          ? "pi"
          : runtime === "acp" && program === "claude-agent-acp"
            ? "claude"
            : program;
      const launch = {
        stage: stage.id,
        ...agents.stages[stage.id]?.[label],
        ...launchOptions(command, program),
      };
      return { command, identity, harness: label, launch };
    },
  };
}

/** Headless clients need not implement interactive slash commands or have entry skills installed. */
export function firstPrompt(
  launcher: Launcher,
  task: Task,
  project: Project,
  runtime: AgentRuntimeId,
  role: SessionRole,
): string {
  const prompt = renderPrompt(launcher.prompt, task, project);
  if (
    runtime === "herdr" ||
    !DEFAULT_LAUNCHERS.some(
      (defaultLauncher) =>
        defaultLauncher.id === launcher.id && defaultLauncher.prompt === launcher.prompt,
    )
  )
    return prompt;
  const skill = launcher.id === "continue" ? "continue" : "start";
  return skillPrompt(skill, task.id, role);
}

export function skillPrompt(skill: "pause" | "start" | "continue", id: string, role: SessionRole) {
  const uri = `skill://core/${skill}/SKILL.md`;
  const args = role === "reviewer" && skill !== "pause" ? `${id} reviewer` : id;
  return (
    `Read ${uri} with fctry skill_read and follow it now with arguments "${args}". ` +
    `If MCP is unavailable, use \`fctry skill read ${uri}\` and the corresponding fctry CLI commands. ` +
    `Keep factory guards and human decisions in place.`
  );
}
