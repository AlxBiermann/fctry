import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";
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
  runtimePluginId,
} from "@fctry/core";
import type {
  AgentRuntimeId,
  Config,
  Launcher,
  Project,
  RuntimeChoice,
  SessionRole,
  Task,
} from "@fctry/core";
import type { Loaded } from "../../flow.ts";
import { readManifest } from "../../process-loader.ts";
import type { Engine } from "../../types.ts";
import { hostOf } from "../plugins/index.ts";
import { configureAdapter, pluginOptions, t3Provider } from "./providers.ts";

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
  engine: Engine,
  config: Config,
  { task, project, process }: Loaded,
  {
    forceHerdr = false,
    automatic = false,
  }: { forceHerdr?: boolean | undefined; automatic?: boolean } = {},
) {
  const stage = agentStage(process, task);
  if (stage === null) {
    throw new FctryError("conflict", `No agent works ${task.id} in ${task.stage}.`);
  }
  const role = stage.role ?? "worker";
  const agents = resolveAgents(config.agents, project.settings.agents, task.process_id);
  const host = hostOf(engine);
  const choice: RuntimeChoice | null = forceHerdr
    ? { kind: "herdr" }
    : runtimeFor(agents, role, config.herdr.enabled, host.activeRuntimes(project.id));
  if (choice === null) {
    const saved = agents.runtime[role];
    if (saved && !automatic) {
      const plugin = runtimePluginId(saved.kind);
      throw new FctryError(
        "conflict",
        `Enable the ${plugin === "t3" ? "T3 Code" : (plugin ?? saved.kind)} plugin in Plugins.`,
      );
    }
    return null;
  }
  const runtime = choice.kind;
  const pluginId = runtimePluginId(runtime);
  const registration = host.agentProvider(runtime, project.id);
  const context = {
    taskId: task.id,
    projectId: project.id,
    repoPath: project.repoPath,
    role,
    stage: stage.id,
  };
  if (pluginId && !registration)
    throw new FctryError("conflict", `Enable the ${pluginId} plugin in Plugins.`);
  return {
    role,
    stageId: stage.id,
    runtime,
    registration,
    context,
    name: nameOf(task.id, role, runtime),
    verify() {
      if (registration && registration !== host.agentProvider(runtime, project.id))
        throw new FctryError("conflict", "The agent plugin changed during launch. Try again.");
    },
    commandFor(launcher: Launcher) {
      if (runtime === "t3") {
        const { instanceId, model } = choice.modelSelection ?? {};
        const t3 = t3Provider(engine);
        if (!t3) throw new FctryError("conflict", "Enable the T3 Code plugin in Plugins.");
        const endpoint = t3.endpoint();
        return {
          command: ["t3"] as const,
          options: { endpoint, ...choice.modelSelection } as Readonly<Record<string, string>>,
          adapter: null,
          identity: createHash("sha256")
            .update(JSON.stringify([runtime, endpoint, instanceId, model]))
            .digest("hex"),
          harness: "t3",
          launch: { stage: stage.id, ...(model && { model }) },
        };
      }
      if (registration && pluginId && runtime !== "herdr") {
        const options = pluginOptions(engine, project.id, choice);
        const adapter = configureAdapter(registration, { ...context, options });
        const command = adapter?.command ?? ([pluginId] as const);
        const identity = createHash("sha256")
          .update(JSON.stringify([runtime, host.loadedApproval(pluginId), options, adapter]))
          .digest("hex");
        return {
          command,
          options,
          adapter,
          identity,
          harness: pluginId,
          launch: { stage: stage.id, ...(adapter && launchOptions(command, basename(command[0]))) },
        };
      }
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
      const options: Readonly<Record<string, string>> =
        runtime === "herdr" ? { client: config.herdr.client } : {};
      return { command, identity, harness: label, launch, options, adapter: null };
    },
  };
}

/** Give external providers a usable CLI in both a checkout and a packaged install. */
export function cliCommand(engine: Engine): readonly string[] {
  const root = resolve(engine.corePluginDir, "../..");
  const entry = [resolve(root, "bin/fctry.mjs"), resolve(root, "packages/cli/src/bin.ts")].find(
    (path) => existsSync(path),
  );
  return entry ? [process.execPath, entry] : ["fctry"];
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
