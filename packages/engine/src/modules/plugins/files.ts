import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { PLUGIN_APPROVAL_FILE_CAP_BYTES, PLUGIN_MANIFEST_FILE, configSchema } from "@fctry/core";
import type { Config, PluginFile } from "@fctry/core";
import { z } from "zod";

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

/** Whether a file or directory name stays out of a plugin's files: `node_modules` and dot names. */
export function skippedName(name: string): boolean {
  return name === "node_modules" || name.startsWith(".");
}

/** A plugin's files as they are on disk now, with the approval they would get. */
export interface PluginSnapshot {
  files: PluginFile[];
  /** `{"files": {path: sha256}}` of every covered file, as `approve` stores it. */
  approval: string;
  /** The bytes of `fctry-plugin.json` that were hashed; null without one. */
  manifest: Buffer | null;
}

/**
 * Every file of a plugin by relative path, sorted, with its size, sha256 and whether the
 * approval covers it. `node_modules` and dot names are left out; a symbolic link to a file counts
 * as that file, a link to a directory is not followed.
 */
export async function snapshotPlugin(dir: string): Promise<PluginSnapshot> {
  const files: PluginFile[] = [];
  let manifest: Buffer | null = null;
  async function walk(current: string, prefix: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (skippedName(entry.name)) continue;
      const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(path, rel);
        continue;
      }
      if (!entry.isFile() && !(entry.isSymbolicLink() && (await isFile(path)))) continue;
      const content = await readFile(path);
      if (rel === PLUGIN_MANIFEST_FILE) manifest = content;
      files.push({
        path: rel,
        size: content.length,
        sha256: sha256(content),
        covered: content.length <= PLUGIN_APPROVAL_FILE_CAP_BYTES,
      });
    }
  }
  await walk(dir, "");
  const covered = Object.fromEntries(
    files.filter((file) => file.covered).map((file) => [file.path, file.sha256]),
  );
  return { files, approval: JSON.stringify({ files: covered }), manifest };
}

const approvalSchema = z.object({ files: z.record(z.string(), z.string()) });

/** The `{path: sha256}` map of a stored approval; null for none or the format before 0.2. */
export function approvedFiles(stored: string | null): Record<string, string> | null {
  if (stored === null) return null;
  try {
    const parsed = approvalSchema.safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data.files : null;
  } catch {
    return null;
  }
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
