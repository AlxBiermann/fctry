import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FctryError, applyAgentsPatch, configSchema, zodIssueLines } from "@fctry/core";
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
    reviewRounds: patch.reviewRounds ?? current.reviewRounds,
    ...(patch.port === undefined ? {} : { port: patch.port }),
    ...(patch.herdr === undefined
      ? {}
      : {
          herdr: {
            enabled: patch.herdr.enabled ?? current.herdr.enabled,
            client: patch.herdr.client ?? current.herdr.client,
          },
        }),
    ...(patch.launchers === undefined ? {} : { launchers: patch.launchers }),
    ...(patch.agents === undefined
      ? {}
      : { agents: applyAgentsPatch(current.agents, patch.agents) }),
    ...(patch.projectDefaults === undefined
      ? {}
      : {
          projectDefaults: {
            harness: patch.projectDefaults.harness ?? current.projectDefaults.harness,
            worktrees: patch.projectDefaults.worktrees ?? current.projectDefaults.worktrees,
            autoLaunch: {
              ...current.projectDefaults.autoLaunch,
              ...patch.projectDefaults.autoLaunch,
            },
          },
        }),
    ...(patch.scheduler === undefined
      ? {}
      : { scheduler: { ...current.scheduler, ...patch.scheduler } }),
    ...(patch.updateCheck === undefined ? {} : { updateCheck: patch.updateCheck }),
  });
  // The mode applies when the file is created; a file the user made keeps the mode they chose.
  await writeFile(configPath(home), `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  return next;
}
