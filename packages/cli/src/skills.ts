import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ENTRY_SKILLS } from "@fctry/core";
import type { InstallHarness } from "@fctry/core";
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

/** `fctry mcp config`: the HTTP and the stdio MCP server snippets. */
export function mcpConfigText(port: number): string {
  const http = {
    mcpServers: { fctry: { type: "http", url: `http://127.0.0.1:${String(port)}/mcp` } },
  };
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

/** The entry skill directories of the core plugin; every one must exist. */
function entrySkillDirs(env: Env): { name: string; dir: string }[] {
  const skills = join(corePluginDir(env), "skills");
  return ENTRY_SKILLS.map((name) => {
    const dir = join(skills, name);
    if (!existsSync(join(dir, "SKILL.md"))) {
      throw commandError(
        `The core plugin has no entry skill ${name}: ${join(dir, "SKILL.md")} is missing.`,
      );
    }
    return { name, dir };
  });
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

async function installClaude(env: Env): Promise<string> {
  const root = join(homeFiles(fctryHome(env)).harness, "claude");
  const dir = join(root, "fctry");
  const skills = entrySkillDirs(env);
  await rm(dir, { recursive: true, force: true });
  await mkdir(join(dir, ".claude-plugin"), { recursive: true });
  await writeFile(
    join(dir, ".claude-plugin/plugin.json"),
    json({ name: "fctry", version: VERSION, description: PLUGIN_DESCRIPTION }),
  );
  for (const skill of skills) {
    await cp(skill.dir, join(dir, "skills", skill.name), { recursive: true });
  }
  const port = await daemonPort(env);
  await writeFile(
    join(dir, ".mcp.json"),
    json({ mcpServers: { fctry: { type: "http", url: `http://127.0.0.1:${String(port)}/mcp` } } }),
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
  return [
    `Wrote the fctry plugin for Claude Code to ${dir}.`,
    "",
    "Load it for one session:",
    `  claude --plugin-dir ${shellWord(dir)}`,
    "",
    "Install it for every session:",
    `  claude plugin marketplace add ${shellWord(root)}`,
    "  claude plugin install fctry@fctry",
    "",
    `The entry skills then run as ${ENTRY_SKILLS.map((name) => `/fctry:${name}`).join(", ")}.`,
  ].join("\n");
}

async function installAgents(env: Env): Promise<string> {
  const root = join(userHome(env), ".agents/skills");
  const skills = entrySkillDirs(env);
  const written: string[] = [];
  for (const skill of skills) {
    const name = `fctry-${skill.name}`;
    const dest = join(root, name);
    await rm(dest, { recursive: true, force: true });
    await cp(skill.dir, dest, { recursive: true });
    const file = join(dest, "SKILL.md");
    await writeFile(file, renameSkill(await readFile(file, "utf8"), name));
    written.push(`  ${file}`);
  }
  return [
    `Wrote the fctry entry skills to ${root}:`,
    ...written,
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
