import { execFile } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";
import { userHome } from "./paths.ts";
import { claudeInstallCommands, claudePluginDirs, shellLine } from "./skills.ts";
import type { ClaudePlugin } from "./skills.ts";

type Env = Readonly<Record<string, string | undefined>>;

const run = promisify(execFile);

/** The harnesses `fctry setup` knows, in the order it lists them. */
export const SETUP_HARNESSES = [
  "claude",
  "codex",
  "cursor",
  "gemini",
  "opencode",
  "omp",
  "agents",
] as const;
export type SetupHarness = (typeof SETUP_HARNESSES)[number];

/**
 * How a harness gets the fctry MCP server: Claude Code through the fctry plugin, others through
 * their own `mcp add` command, a JSON file under the user's home, or by hand.
 */
type McpWay =
  | { kind: "plugin" }
  | { kind: "cli"; argv: (url: string) => string[]; inHome?: boolean }
  | { kind: "json"; file: string; entry: (url: string) => Record<string, string> }
  | { kind: "manual" };

/**
 * Where a harness keeps its MCP servers, for `fctry doctor`: the file under the user's home and
 * how to find the fctry entry in its text.
 */
interface McpConfig {
  file: string;
  read(text: string): McpEntry;
}

/** The fctry entry of a harness's MCP config: its HTTP URL, a stdio command, or none. */
export type McpEntry = { kind: "url"; url: string } | { kind: "stdio" } | { kind: "missing" };

interface HarnessSpec {
  title: string;
  /** Commands on PATH that show the harness is installed. */
  bins: readonly string[];
  /** Directories under the user's home that show the harness is installed. */
  dirs: readonly string[];
  /** `plugin`: the Claude Code plugin; `agents`: `~/.agents/skills`, read by the others. */
  skills: "plugin" | "agents";
  mcp: McpWay;
  /** Where the MCP servers are configured; null when fctry cannot check it. */
  config: McpConfig | null;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The entry `servers.fctry` of a JSON MCP config: `url` or `httpUrl`, else `command`. */
function jsonEntry(servers: unknown): McpEntry {
  const entry = isObject(servers) ? servers.fctry : undefined;
  if (!isObject(entry)) return { kind: "missing" };
  const url = entry.url ?? entry.httpUrl;
  if (typeof url === "string") return { kind: "url", url };
  return typeof entry.command === "string" ? { kind: "stdio" } : { kind: "missing" };
}

/** A JSON config's top-level `key` (`mcpServers`, `mcp`), read by `jsonEntry`. */
const jsonConfig =
  (key: string) =>
  (text: string): McpEntry => {
    const config: unknown = JSON.parse(text);
    return jsonEntry(isObject(config) ? config[key] : undefined);
  };

/** Codex's `[mcp_servers.fctry]` table of `config.toml`. */
function codexEntry(text: string): McpEntry {
  const table = /^\[mcp_servers\.fctry\][ \t]*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(text)?.[1];
  if (table === undefined) return { kind: "missing" };
  const url = /^url\s*=\s*"([^"]*)"/m.exec(table)?.[1];
  if (url !== undefined) return { kind: "url", url };
  return /^command\s*=/m.test(table) ? { kind: "stdio" } : { kind: "missing" };
}

export const HARNESSES: Readonly<Record<SetupHarness, HarnessSpec>> = {
  claude: {
    title: "Claude Code",
    bins: ["claude"],
    dirs: [".claude"],
    skills: "plugin",
    mcp: { kind: "plugin" },
    // The plugin's own MCP config; `pluginInstalled` checks that Claude Code installed it.
    config: null,
  },
  codex: {
    title: "Codex",
    bins: ["codex"],
    dirs: [".codex"],
    skills: "agents",
    mcp: { kind: "cli", argv: (url) => ["codex", "mcp", "add", "fctry", "--url", url] },
    config: { file: ".codex/config.toml", read: codexEntry },
  },
  cursor: {
    title: "Cursor",
    bins: ["cursor-agent", "cursor"],
    dirs: [".cursor"],
    skills: "agents",
    mcp: { kind: "json", file: ".cursor/mcp.json", entry: (url) => ({ url }) },
    config: { file: ".cursor/mcp.json", read: jsonConfig("mcpServers") },
  },
  gemini: {
    title: "Gemini CLI",
    bins: ["gemini"],
    dirs: [".gemini"],
    skills: "agents",
    mcp: {
      kind: "cli",
      argv: (url) => ["gemini", "mcp", "add", "-s", "user", "--transport", "http", "fctry", url],
    },
    config: { file: ".gemini/settings.json", read: jsonConfig("mcpServers") },
  },
  opencode: {
    title: "OpenCode",
    bins: ["opencode"],
    dirs: [".config/opencode"],
    skills: "agents",
    // `opencode mcp add` writes the project config inside a project, the global one elsewhere.
    mcp: {
      kind: "cli",
      argv: (url) => ["opencode", "mcp", "add", "fctry", "--url", url],
      inHome: true,
    },
    config: { file: ".config/opencode/opencode.json", read: jsonConfig("mcp") },
  },
  omp: {
    title: "omp",
    bins: ["omp"],
    dirs: [".omp"],
    skills: "agents",
    mcp: { kind: "json", file: ".omp/agent/mcp.json", entry: (url) => ({ type: "http", url }) },
    config: { file: ".omp/agent/mcp.json", read: jsonConfig("mcpServers") },
  },
  agents: {
    title: "Other agents",
    bins: [],
    dirs: [],
    skills: "agents",
    mcp: { kind: "manual" },
    config: null,
  },
};

/** The executable `bin` on the PATH of `env`, or null. */
export function onPath(bin: string, env: Env): string | null {
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (dir === "") continue;
    const file = join(dir, bin);
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return file;
    } catch {
      // Not here; try the next directory.
    }
  }
  return null;
}

/** The harnesses whose command is on PATH or whose directory exists in the user's home. */
export function detectHarnesses(env: Env): SetupHarness[] {
  const home = userHome(env);
  return SETUP_HARNESSES.filter((id) => {
    const spec = HARNESSES[id];
    return (
      spec.bins.some((bin) => onPath(bin, env) !== null) ||
      spec.dirs.some((dir) => existsSync(join(home, dir)))
    );
  });
}

/**
 * One step of the setup: `done`, `failed`, `todo` when it is left to the user, or `planned` for
 * what `--dry-run` would do; `text` says what happened or what to do.
 */
export interface StepResult {
  state: "done" | "failed" | "todo" | "planned";
  text: string;
}

/** What setting `mcpServers.fctry` in a JSON file comes to. */
type JsonPlan =
  | { kind: "same" }
  | { kind: "write"; text: string; existed: boolean }
  /** Not plain JSON (comments, trailing commas) or not an object: the file is left alone. */
  | { kind: "unreadable"; reason: string };

/** The new text of the JSON file at `file` with `mcpServers.fctry` set, keeping every other key. */
async function planMcpJson(file: string, entry: Record<string, string>): Promise<JsonPlan> {
  let config: Record<string, unknown> = {};
  const text = existsSync(file) ? await readFile(file, "utf8") : "";
  if (text.trim() !== "") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { kind: "unreadable", reason: "it is not plain JSON (comments or trailing commas?)" };
    }
    if (!isObject(parsed))
      return { kind: "unreadable", reason: "its top level is not a JSON object" };
    config = parsed;
  }
  const servers = isObject(config.mcpServers) ? config.mcpServers : {};
  if (JSON.stringify(servers.fctry) === JSON.stringify(entry)) return { kind: "same" };
  config.mcpServers = { ...servers, fctry: entry };
  return { kind: "write", text: `${JSON.stringify(config, null, 2)}\n`, existed: text !== "" };
}

/** `<file>.fctry-<UTC time>.bak`, the copy of a file made before setup changes it. */
export function backupPath(file: string, now: Date): string {
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
  return `${file}.fctry-${stamp}.bak`;
}

/** The last non-empty line of a failed command's output. */
function failureLine(error: unknown): string {
  const { stderr, stdout, message } = error as {
    stderr?: string;
    stdout?: string;
    message?: string;
  };
  const lines = `${stderr ?? ""}\n${stdout ?? ""}`.split("\n").map((line) => line.trim());
  return lines.filter((line) => line !== "").at(-1) ?? message ?? "failed";
}

export async function runArgv(
  argv: readonly string[],
  env: Env,
  cwd?: string,
  timeoutMs = 60_000,
): Promise<StepResult> {
  const [bin = "", ...args] = argv;
  try {
    await run(bin, args, { env, cwd, timeout: timeoutMs });
    return { state: "done", text: "" };
  } catch (error) {
    return { state: "failed", text: `\`${shellLine(argv)}\` failed: ${failureLine(error)}` };
  }
}

/** `~/…` for a path under the user's home. */
export function tildePath(path: string, env: Env): string {
  const home = userHome(env);
  return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/** What to do by hand to give `harness` the fctry MCP server at `url`. */
export function manualMcp(
  harness: SetupHarness,
  url: string,
  plugin: ClaudePlugin | null,
  env: Env,
): string {
  const spec = HARNESSES[harness];
  const way = spec.mcp;
  switch (way.kind) {
    case "plugin":
      return plugin === null
        ? `${spec.title}: run fctry skills install --harness claude`
        : `${spec.title}: run ${claudeInstallCommands(plugin).map(shellLine).join(" && ")}`;
    case "cli":
      return `${spec.title}: run ${shellLine(way.argv(url))}`;
    case "json":
      return `${spec.title}: add "fctry": ${JSON.stringify(way.entry(url))} to "mcpServers" in ${tildePath(join(userHome(env), way.file), env)}`;
    case "manual":
      return `${spec.title}: add the MCP server at ${url} (fctry mcp config prints the config)`;
  }
}

/**
 * Registers the fctry MCP server at `url` with `harness`; Claude Code gets the fctry plugin. A JSON
 * config is backed up beside itself before it changes. With `dryRun`, says what it would do.
 */
export async function registerMcp(
  harness: SetupHarness,
  url: string,
  plugin: ClaudePlugin | null,
  env: Env,
  dryRun = false,
): Promise<StepResult> {
  const spec = HARNESSES[harness];
  const way = spec.mcp;
  const missing = (bin: string): StepResult => ({
    state: "failed",
    text: `${bin} is not on PATH. ${manualMcp(harness, url, plugin, env)}`,
  });
  switch (way.kind) {
    case "plugin": {
      if (plugin === null) return { state: "failed", text: manualMcp(harness, url, plugin, env) };
      if (dryRun) {
        const commands = claudeInstallCommands(plugin).map(shellLine).join(" && ");
        return { state: "planned", text: `${spec.title}: would run ${commands}` };
      }
      if (onPath("claude", env) === null) return missing("claude");
      for (const argv of claudeInstallCommands(plugin)) {
        const result = await runArgv(argv, env);
        if (result.state === "failed") return result;
      }
      return {
        state: "done",
        text: `${spec.title}: installed the fctry plugin with skills and MCP server`,
      };
    }
    case "cli": {
      const argv = way.argv(url);
      const bin = argv[0] ?? "";
      if (dryRun) return { state: "planned", text: `${spec.title}: would run ${shellLine(argv)}` };
      if (onPath(bin, env) === null) return missing(bin);
      const result = await runArgv(argv, env, way.inHome === true ? userHome(env) : undefined);
      return result.state === "done"
        ? { state: "done", text: `${spec.title}: added the MCP server ${url}` }
        : result;
    }
    case "json": {
      const file = join(userHome(env), way.file);
      const shown = tildePath(file, env);
      const plan = await planMcpJson(file, way.entry(url));
      switch (plan.kind) {
        case "unreadable":
          return {
            state: "todo",
            text: `${shown} was left alone: ${plan.reason}. ${manualMcp(harness, url, plugin, env)}`,
          };
        case "same":
          return { state: "done", text: `${spec.title}: ${shown} already has the MCP server` };
        case "write": {
          const backup = plan.existed ? backupPath(file, new Date()) : null;
          const saved = backup === null ? "" : ` (backup: ${tildePath(backup, env)})`;
          if (dryRun) {
            const indented = plan.text.trimEnd().replaceAll("\n", "\n    ");
            return {
              state: "planned",
              text: `${spec.title}: would write ${shown}${saved}:\n    ${indented}`,
            };
          }
          if (backup !== null) await copyFile(file, backup);
          await mkdir(dirname(file), { recursive: true });
          await writeFile(file, plan.text);
          return { state: "done", text: `${spec.title}: added the MCP server to ${shown}${saved}` };
        }
      }
    }
    case "manual":
      return { state: "todo", text: manualMcp(harness, url, plugin, env) };
  }
}

/** What `fctry doctor` finds of fctry in a harness: its entry skills and its MCP server entry. */
export interface HarnessSetup {
  skills: boolean;
  /** `unknown`: fctry cannot read the harness's config; `file` names it when there is one. */
  mcp: McpEntry | { kind: "unknown"; file: string | null };
}

/** Whether Claude Code lists the fctry plugin as installed. */
export async function pluginInstalled(env: Env): Promise<boolean> {
  try {
    const file = join(userHome(env), ".claude/plugins/installed_plugins.json");
    return (await readFile(file, "utf8")).includes('"fctry@fctry"');
  } catch {
    return false;
  }
}

/** The fctry entry skills and MCP server of `harness`, as its files show them. */
export async function harnessSetup(harness: SetupHarness, env: Env): Promise<HarnessSetup> {
  const spec = HARNESSES[harness];
  if (spec.skills === "plugin") {
    const { dir } = claudePluginDirs(env);
    const written = existsSync(join(dir, "skills/start/SKILL.md"));
    if (!(await pluginInstalled(env))) return { skills: false, mcp: { kind: "missing" } };
    try {
      const text = await readFile(join(dir, ".mcp.json"), "utf8");
      return { skills: written, mcp: jsonConfig("mcpServers")(text) };
    } catch {
      return { skills: written, mcp: { kind: "missing" } };
    }
  }
  const skills = existsSync(join(userHome(env), ".agents/skills/fctry-start/SKILL.md"));
  if (spec.config === null) return { skills, mcp: { kind: "unknown", file: null } };
  const file = join(userHome(env), spec.config.file);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return { skills, mcp: { kind: "missing" } };
  }
  try {
    return { skills, mcp: spec.config.read(text) };
  } catch {
    return { skills, mcp: { kind: "unknown", file: tildePath(file, env) } };
  }
}
