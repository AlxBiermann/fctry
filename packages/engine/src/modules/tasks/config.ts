import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FctryError, configSchema, zodIssueLines } from "@fctry/core";
import type { Config, SettingsPatch } from "@fctry/core";

export function configPath(home: string): string {
  return join(home, "config.json");
}

/** `<home>/config.json` with defaults for missing keys; a missing file is all defaults. */
export async function readConfig(home: string): Promise<Config> {
  let raw: unknown = {};
  try {
    raw = JSON.parse(await readFile(configPath(home), "utf8")) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new FctryError("conflict", `${configPath(home)} is not valid JSON. Fix or delete it.`);
    }
  }
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    throw new FctryError(
      "conflict",
      `${configPath(home)} is not valid. Fix or delete it.`,
      zodIssueLines(parsed.error),
    );
  }
  return parsed.data;
}

export async function writeConfig(home: string, patch: SettingsPatch): Promise<Config> {
  const current = await readConfig(home);
  const next = configSchema.parse({
    ...current,
    ...(patch.port === undefined ? {} : { port: patch.port }),
    ...(patch.herdr === undefined ? {} : { herdr: patch.herdr }),
    ...(patch.launchers === undefined ? {} : { launchers: patch.launchers }),
  });
  await writeFile(configPath(home), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

/** `herdr --version`: whether herdr is on PATH, and its version line. */
export function herdrVersion(): Promise<{ available: boolean; version: string | null }> {
  const { promise, resolve } = Promise.withResolvers<{
    available: boolean;
    version: string | null;
  }>();
  execFile("herdr", ["--version"], { timeout: 5000, encoding: "utf8" }, (error, stdout) => {
    if (error === null) resolve({ available: true, version: stdout.trim() || null });
    else resolve({ available: false, version: null });
  });
  return promise;
}
