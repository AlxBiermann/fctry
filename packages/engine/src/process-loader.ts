import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CORE_PLUGIN_ID,
  FctryError,
  PLUGIN_MANIFEST_FILE,
  pluginManifestSchema,
  processSchema,
  zodIssueLines,
} from "@fctry/core";
import type { PluginManifest, Process } from "@fctry/core";
import type { ProcessRegistry } from "./types.ts";

async function readJson(file: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new FctryError(
      code === "ENOENT" ? "not_found" : "plugin_error",
      code === "ENOENT" ? `${file} does not exist` : `${file}: ${String(error)}`,
    );
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new FctryError("plugin_error", `${file}: ${(error as Error).message}`);
  }
}

/** `<dir>/fctry-plugin.json` parsed; `plugin_error` with the issue lines when it is invalid. */
export async function readManifest(dir: string): Promise<PluginManifest> {
  const file = join(dir, PLUGIN_MANIFEST_FILE);
  const parsed = pluginManifestSchema.safeParse(await readJson(file));
  if (!parsed.success) {
    throw new FctryError("plugin_error", `${file} is not valid`, zodIssueLines(parsed.error));
  }
  return parsed.data;
}

/** The process files a manifest lists, parsed in manifest order. */
export async function readPluginProcesses(
  dir: string,
  manifest: PluginManifest,
): Promise<Process[]> {
  const processes: Process[] = [];
  for (const path of manifest.processes ?? []) {
    const file = join(dir, path);
    const parsed = processSchema.safeParse(await readJson(file));
    if (!parsed.success) {
      throw new FctryError("plugin_error", `${file} is not valid`, zodIssueLines(parsed.error));
    }
    processes.push(parsed.data);
  }
  return processes;
}

/**
 * Registers the built-in plugin's processes as global processes (`core/<id>`); a duplicate id
 * prefix is refused by the registry.
 */
export async function loadCoreProcesses(
  registry: ProcessRegistry,
  corePluginDir: string,
): Promise<PluginManifest> {
  const manifest = await readManifest(corePluginDir);
  if (manifest.id !== CORE_PLUGIN_ID) {
    throw new FctryError(
      "plugin_error",
      `${join(corePluginDir, PLUGIN_MANIFEST_FILE)} has id ${manifest.id}, not ${CORE_PLUGIN_ID}`,
    );
  }
  for (const process of await readPluginProcesses(corePluginDir, manifest)) {
    registry.add(CORE_PLUGIN_ID, process);
  }
  return manifest;
}
