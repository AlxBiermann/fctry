import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { APPROVAL_FILES, configSchema } from "@fctry/core";
import type { Config, PluginFile } from "@fctry/core";

/** Directories never listed on the approval page. */
const SKIPPED_DIRS: Record<string, true> = { node_modules: true, ".git": true };

export function sha256(content: Buffer | string): string {
  return createHash("sha256").update(content).digest("hex");
}

export async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** Names of the directories directly below `dir`, sorted; none when `dir` is missing. */
export async function dirNames(dir: string): Promise<string[]> {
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

/** Every file of a plugin with its size and sha256, by relative path, sorted. */
export async function pluginFiles(dir: string): Promise<PluginFile[]> {
  const files: PluginFile[] = [];
  async function walk(current: string, prefix: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        if (SKIPPED_DIRS[entry.name] !== true) await walk(path, rel);
      } else if (entry.isFile()) {
        const content = await readFile(path);
        files.push({ path: rel, size: content.length, sha256: sha256(content) });
      }
    }
  }
  await walk(dir, "");
  return files;
}

/** The sha256 of each approval file present (`fctry-plugin.json`, `server.mjs`, `ui.mjs`), as stored JSON. */
export async function approvalHashes(dir: string): Promise<string> {
  const hashes: Record<string, string> = {};
  for (const file of APPROVAL_FILES) {
    try {
      hashes[file] = sha256(await readFile(join(dir, file)));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return JSON.stringify(hashes);
}

/** `name` and `description` of a `SKILL.md` frontmatter (single-line `key: value` entries). */
export function frontmatter(text: string): Record<string, string> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const fields: Record<string, string> = {};
  for (const line of (match?.[1] ?? "").split(/\r?\n/)) {
    const pair = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (pair?.[1] === undefined) continue;
    fields[pair[1]] = (pair[2] ?? "").trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return fields;
}

/** `<home>/config.json` with defaults; an unreadable file is all defaults. */
export async function readHomeConfig(home: string): Promise<Config> {
  try {
    const parsed = configSchema.safeParse(
      JSON.parse(await readFile(join(home, "config.json"), "utf8")),
    );
    if (parsed.success) return parsed.data;
  } catch {
    // A missing or broken config.json is reported by settings.get; plugins use the defaults.
  }
  return configSchema.parse({});
}

/** The last `max` lines of `text`, without a trailing empty line. */
export function lastLines(text: string, max: number): string[] {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines.slice(-max);
}

export async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}
