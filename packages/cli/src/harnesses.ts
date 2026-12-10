import { execFile } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";
import { userHome } from "./paths.ts";
import { claudeInstallCommands, shellLine } from "./skills.ts";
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

interface HarnessSpec {
  title: string;
  /** Commands on PATH that show the harness is installed. */
  bins: readonly string[];
  /** Directories under the user's home that show the harness is installed. */
  dirs: readonly string[];
  /** `plugin`: the Claude Code plugin; `agents`: `~/.agents/skills`, read by the others. */
  skills: "plugin" | "agents";
  mcp: McpWay;
}

export const HARNESSES: Readonly<Record<SetupHarness, HarnessSpec>> = {
  claude: {
    title: "Claude Code",
    bins: ["claude"],
    dirs: [".claude"],
    skills: "plugin",
    mcp: { kind: "plugin" },
  },
  codex: {
    title: "Codex",
    bins: ["codex"],
    dirs: [".codex"],
    skills: "agents",
    mcp: { kind: "cli", argv: (url) => ["codex", "mcp", "add", "fctry", "--url", url] },
  },
  cursor: {
    title: "Cursor",
    bins: ["cursor-agent", "cursor"],
    dirs: [".cursor"],
    skills: "agents",
    mcp: { kind: "json", file: ".cursor/mcp.json", entry: (url) => ({ url }) },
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
  },
  omp: {
    title: "omp",
    bins: ["omp"],
    dirs: [".omp"],
    skills: "agents",
    mcp: { kind: "json", file: ".omp/agent/mcp.json", entry: (url) => ({ type: "http", url }) },
  },
  agents: {
    title: "Other agents",
    bins: [],
    dirs: [],
    skills: "agents",
    mcp: { kind: "manual" },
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
 * One step of the setup: `done`, `failed`, or `todo` when it is left to the user; `text` says what
 * happened or what to do.
 */
export interface StepResult {
  state: "done" | "failed" | "todo";
  text: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Sets `mcpServers.fctry` in the JSON file at `file`, keeping every other key. */
async function mergeMcpJson(file: string, entry: Record<string, string>): Promise<void> {
  let config: Record<string, unknown> = {};
  if (existsSync(file)) {
    const text = await readFile(file, "utf8");
    if (text.trim() !== "") {
      const parsed: unknown = JSON.parse(text);
      if (!isObject(parsed)) throw new Error("its top level is not a JSON object");
      config = parsed;
    }
  }
  const servers = isObject(config.mcpServers) ? config.mcpServers : {};
  config.mcpServers = { ...servers, fctry: entry };
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(config, null, 2)}\n`);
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

async function runArgv(argv: readonly string[], env: Env, cwd?: string): Promise<StepResult> {
  const [bin = "", ...args] = argv;
  try {
    await run(bin, args, { env, cwd, timeout: 60_000 });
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

/** Registers the fctry MCP server at `url` with `harness`; Claude Code gets the fctry plugin. */
export async function registerMcp(
  harness: SetupHarness,
  url: string,
  plugin: ClaudePlugin | null,
  env: Env,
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
      if (onPath(bin, env) === null) return missing(bin);
      const result = await runArgv(argv, env, way.inHome === true ? userHome(env) : undefined);
      return result.state === "done"
        ? { state: "done", text: `${spec.title}: added the MCP server ${url}` }
        : result;
    }
    case "json": {
      const file = join(userHome(env), way.file);
      try {
        await mergeMcpJson(file, way.entry(url));
      } catch (error) {
        return {
          state: "failed",
          text: `${tildePath(file, env)} was left alone: ${(error as Error).message}. ${manualMcp(harness, url, plugin, env)}`,
        };
      }
      return {
        state: "done",
        text: `${spec.title}: added the MCP server to ${tildePath(file, env)}`,
      };
    }
    case "manual":
      return { state: "todo", text: manualMcp(harness, url, plugin, env) };
  }
}
