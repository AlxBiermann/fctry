import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  GATE_CONFIG_PATH,
  gateConfigSchema,
  zodIssueLines,
  type GateConfigView,
  type Project,
} from "@fctry/core";

export interface LoadedGateConfig extends GateConfigView {
  /** SHA-256 of the file or the serialized local gate; null when missing. */
  sha: string | null;
}

/** Never read from the task worktree: a branch cannot loosen the gate that judges it. */
export async function loadGateConfig(project: Project): Promise<LoadedGateConfig> {
  const config = project.settings.gate;
  if (config !== undefined) {
    const sha = createHash("sha256").update(JSON.stringify(config)).digest("hex");
    return { scope: "user", path: null, exists: true, config, problems: [], sha };
  }
  const path = join(project.repoPath, GATE_CONFIG_PATH);
  const scope = "repo";
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return { scope, path, exists: false, config: null, problems: [], sha: null };
    }
    throw error;
  }
  const sha = createHash("sha256").update(text).digest("hex");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { scope, path, exists: true, config: null, problems: [message], sha };
  }
  const parsed = gateConfigSchema.safeParse(json);
  if (!parsed.success) {
    return { scope, path, exists: true, config: null, problems: zodIssueLines(parsed.error), sha };
  }
  return { scope, path, exists: true, config: parsed.data, problems: [], sha };
}
