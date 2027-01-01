import { readFile, readdir, realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import { FctryError, skillUri } from "@fctry/core";
import type { SettingsView, SkillEntry } from "@fctry/core";
import { skillsRoot } from "../../engine.ts";
import type { Handler } from "../../types.ts";
import { herdrFor } from "../herdr/provider.ts";
import { checkAgentsPatch } from "./agents.ts";
import { readConfig, writeConfig } from "./config.ts";
import { handle } from "./handle.ts";

/** `name` and `description` of a `SKILL.md` frontmatter (single-line `key: value` entries). */
function frontmatter(text: string): Record<string, string> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const fields: Record<string, string> = {};
  for (const line of (match?.[1] ?? "").split(/\r?\n/)) {
    const pair = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (pair?.[1] === undefined) continue;
    fields[pair[1]] = (pair[2] ?? "").trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return fields;
}

async function dirNames(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** Every skill of the materialised tree: `<root>/<pluginId>/<skill>/SKILL.md`. */
export async function listSkills(root: string): Promise<SkillEntry[]> {
  const skills: SkillEntry[] = [];
  for (const plugin of await dirNames(root)) {
    for (const name of await dirNames(join(root, plugin))) {
      let text: string;
      try {
        text = await readFile(join(root, plugin, name, "SKILL.md"), "utf8");
      } catch {
        continue;
      }
      const fields = frontmatter(text);
      skills.push({
        uri: skillUri(plugin, name),
        name: fields.name ?? name,
        description: fields.description ?? "",
        plugin,
      });
    }
  }
  return skills;
}

const SKILL_URI = /^skill:\/\/([^/]+)\/([^/]+)\/(.+)$/;

/** The text of a file of a listed skill; `not_found` for anything else. */
export async function readSkillFile(root: string, uri: string): Promise<string> {
  const notFound = new FctryError("not_found", `Skill file ${uri} not found`);
  const match = SKILL_URI.exec(uri);
  if (match?.[1] === undefined || match[2] === undefined || match[3] === undefined) throw notFound;
  const [plugin, name, file] = [match[1], match[2], match[3]];
  const skills = await listSkills(root);
  if (!skills.some((skill) => skill.uri === skillUri(plugin, name))) throw notFound;
  try {
    const skillDir = await realpath(join(root, plugin, name));
    const path = await realpath(join(skillDir, ...file.split("/")));
    if (!path.startsWith(skillDir + sep)) throw notFound;
    return await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof FctryError) throw error;
    throw notFound;
  }
}

export const skillHandlers: [string, Handler][] = [
  handle("skill.list", (_input, { engine }) => listSkills(skillsRoot(engine.home))),
  handle("skill.read", async ({ uri }, { engine }) => ({
    uri,
    text: await readSkillFile(skillsRoot(engine.home), uri),
  })),
  handle("settings.get", async (_input, { engine }): Promise<SettingsView> => {
    const root = skillsRoot(engine.home);
    const provider = herdrFor(engine);
    const unavailable = { available: false, version: null };
    const [config, herdr, herdrApp] = await Promise.all([
      readConfig(engine.home),
      provider?.client("herdr").version() ?? unavailable,
      provider?.client("herdr-app").version() ?? unavailable,
    ]);
    return {
      config,
      home: engine.home,
      version: engine.version,
      skillsRoot: root,
      entrySkillsDir: join(root, "core"),
      herdrPlugin: provider !== null,
      herdr,
      herdrApp,
    };
  }),
  handle("settings.set", async (patch, { engine }) => {
    if (patch.agents !== undefined)
      checkAgentsPatch(engine, "", patch.agents, (await readConfig(engine.home)).agents);
    const config = await writeConfig(engine.home, patch);
    engine.processes.defaultReviewRounds = config.reviewRounds;
    return config;
  }),
];
