import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  GATE_CONFIG_PATH,
  gateConfigSchema,
  zodIssueLines,
  type GateConfigView,
} from "@fctry/core";

export interface LoadedGateConfig extends GateConfigView {
  /** The sha256 of the file's bytes; null when it is missing. */
  sha: string | null;
}

/**
 * Reads `<repoPath>/.fctry/gate.json` from the project's main checkout, never from a task
 * worktree, so a branch cannot loosen the gate that judges it.
 */
export async function loadGateConfig(repoPath: string): Promise<LoadedGateConfig> {
  const path = join(repoPath, GATE_CONFIG_PATH);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return { path, exists: false, config: null, problems: [], sha: null };
    }
    throw error;
  }
  const sha = createHash("sha256").update(text).digest("hex");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { path, exists: true, config: null, problems: [message], sha };
  }
  const parsed = gateConfigSchema.safeParse(json);
  if (!parsed.success) {
    return { path, exists: true, config: null, problems: zodIssueLines(parsed.error), sha };
  }
  return { path, exists: true, config: parsed.data, problems: [], sha };
}
