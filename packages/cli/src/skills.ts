import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ENTRY_SKILLS, pluginIdSchema } from "@fctry/core";
import type { InstallHarness } from "@fctry/core";
import { z } from "zod";
import { configuredPort, readDaemonInfo } from "./daemon.ts";
import { commandError } from "./io.ts";
import { VERSION, corePluginDir, fctryHome, homeFiles, userHome } from "./paths.ts";

type Env = Readonly<Record<string, string | undefined>>;

const PLUGIN_DESCRIPTION = "Delegate and track work in the local fctry factory";

/** The daemon's port: the running one from `run/daemon.json`, else `config.json`. */
export async function daemonPort(env: Env): Promise<number> {
  const home = fctryHome(env);
  return (await readDaemonInfo(home))?.port ?? (await configuredPort(home));
}

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** The MCP endpoint of the daemon on `port`. */
export const mcpUrl = (port: number): string => `http://127.0.0.1:${String(port)}/mcp`;

/** `fctry mcp config`: the HTTP and the stdio MCP server snippets. */
export function mcpConfigText(port: number): string {
  const http = { mcpServers: { fctry: { type: "http", url: mcpUrl(port) } } };
  const stdio = { mcpServers: { fctry: { command: "fctry", args: ["mcp"] } } };
  return [
    "HTTP (the daemon must be running):",
    json(http),
    "stdio (starts the daemon when needed):",
    json(stdio).trimEnd(),
  ].join("\n");
}

/** A path as a shell word. */
function shellWord(path: string): string {
  return /^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replaceAll("'", `'\\''`)}'`;
}

/** The ids in the engine's index of plugin entry skills; none when it is missing or not valid. */
async function pluginEntrySkills(home: string): Promise<string[]> {
  try {
    const text = await readFile(homeFiles(home).entrySkills, "utf8");
    return z.array(pluginIdSchema).parse(JSON.parse(text));
  } catch {
    return [];
  }
}

/**
 * The entry skill directories: the eight of the core plugin, every one of which must exist, then
 * the entry skill of each enabled plugin as the engine materialised it.
 */
async function entrySkillDirs(env: Env): Promise<{ name: string; dir: string }[]> {
  const skills = join(corePluginDir(env), "skills");
  const dirs: { name: string; dir: string }[] = ENTRY_SKILLS.map((name) => {
    const dir = join(skills, name);
    if (!existsSync(join(dir, "SKILL.md"))) {
      throw commandError(
        `The core plugin has no entry skill ${name}: ${join(dir, "SKILL.md")} is missing.`,
      );
    }
    return { name, dir };
  });
  const home = fctryHome(env);
  for (const id of await pluginEntrySkills(home)) {
    const dir = join(homeFiles(home).skills, id, id);
    if (existsSync(join(dir, "SKILL.md"))) dirs.push({ name: id, dir });
  }
  return dirs;
}

/** `text` with its frontmatter `name` set to `name` (frontmatter added when missing). */
export function renameSkill(text: string, name: string): string {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/.exec(text);
  if (match === null) return `---\nname: ${name}\n---\n${text}`;
  const body = match[1] ?? "";
  const front = /^name:.*$/m.test(body)
    ? body.replace(/^name:.*$/m, `name: ${name}`)
    : `name: ${name}\n${body}`;
  return `---\n${front}\n---${match[2] ?? ""}${text.slice(match[0].length)}`;
}

/** Where the Claude Code plugin lives: the marketplace `root` and the plugin `dir` in it. */
export interface ClaudePlugin {
  root: string;
  dir: string;
  /** The names of the entry skills written, each run as `/fctry:<name>`. */
  skills: string[];
}

/** Where the Claude Code plugin is written: the marketplace `root` and the plugin `dir` in it. */
export function claudePluginDirs(env: Env): { root: string; dir: string } {
  const root = join(homeFiles(fctryHome(env)).harness, "claude");
  return { root, dir: join(root, "fctry") };
}

/** Writes the fctry plugin for Claude Code: manifest, entry skills, MCP config, marketplace. */
export async function writeClaudePlugin(env: Env): Promise<ClaudePlugin> {
  const { root, dir } = claudePluginDirs(env);
  const skills = await entrySkillDirs(env);
  await rm(dir, { recursive: true, force: true });
  await mkdir(join(dir, ".claude-plugin"), { recursive: true });
  await writeFile(
    join(dir, ".claude-plugin/plugin.json"),
    json({ name: "fctry", version: VERSION, description: PLUGIN_DESCRIPTION }),
  );
  for (const skill of skills) {
    await cp(skill.dir, join(dir, "skills", skill.name), { recursive: true });
  }
  await writeFile(
    join(dir, ".mcp.json"),
    json({ mcpServers: { fctry: { type: "http", url: mcpUrl(await daemonPort(env)) } } }),
  );
  // `claude --plugin-dir` loads a directory for one session; a persistent install goes
  // through a marketplace, so the parent directory is one with this single plugin.
  await mkdir(join(root, ".claude-plugin"), { recursive: true });
  await writeFile(
    join(root, ".claude-plugin/marketplace.json"),
    json({
      name: "fctry",
      owner: { name: "fctry" },
      plugins: [
        { name: "fctry", source: "./fctry", description: PLUGIN_DESCRIPTION, version: VERSION },
      ],
    }),
  );
  return { root, dir, skills: skills.map((skill) => skill.name) };
}

/** The two `claude plugin` commands that install the plugin for every session. */
export function claudeInstallCommands({ root }: ClaudePlugin): string[][] {
  return [
    ["claude", "plugin", "marketplace", "add", root],
    ["claude", "plugin", "install", "fctry@fctry"],
  ];
}

/** An argument list as one shell line. */
export const shellLine = (argv: readonly string[]): string => argv.map(shellWord).join(" ");

async function installClaude(env: Env): Promise<string> {
  const plugin = await writeClaudePlugin(env);
  const { dir } = plugin;
  return [
    `Wrote the fctry plugin for Claude Code to ${dir}.`,
    "",
    "Load it for one session:",
    `  claude --plugin-dir ${shellWord(dir)}`,
    "",
    "Install it for every session:",
    ...claudeInstallCommands(plugin).map((argv) => `  ${shellLine(argv)}`),
    "",
    `The entry skills then run as ${plugin.skills.map((name) => `/fctry:${name}`).join(", ")}.`,
  ].join("\n");
}

/** Writes the entry skills as `fctry-<name>` to `~/.agents/skills`; returns the SKILL.md files. */
export async function writeAgentSkills(env: Env): Promise<{ root: string; files: string[] }> {
  const root = join(userHome(env), ".agents/skills");
  const skills = await entrySkillDirs(env);
  const files: string[] = [];
  for (const skill of skills) {
    const name = `fctry-${skill.name}`;
    const dest = join(root, name);
    await rm(dest, { recursive: true, force: true });
    await cp(skill.dir, dest, { recursive: true });
    const file = join(dest, "SKILL.md");
    await writeFile(file, renameSkill(await readFile(file, "utf8"), name));
    files.push(file);
  }
  return { root, files };
}

async function installAgents(env: Env): Promise<string> {
  const { root, files } = await writeAgentSkills(env);
  return [
    `Wrote the fctry entry skills to ${root}:`,
    ...files.map((file) => `  ${file}`),
    "",
    "Add the fctry MCP server to your agent's MCP config:",
    "",
    mcpConfigText(await daemonPort(env)),
  ].join("\n");
}

/** `fctry skills install --harness <claude|agents>`: writes the files, returns what to print. */
export function installSkills(harness: InstallHarness, env: Env): Promise<string> {
  return harness === "claude" ? installClaude(env) : installAgents(env);
}
