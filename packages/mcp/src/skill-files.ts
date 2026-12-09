import { existsSync } from "node:fs";
import type { SkillFileEntry, SkillFiles } from "@modelcontextprotocol/server/ext/skills";
import { nodeSkillFiles } from "@modelcontextprotocol/server/ext/skills/node";

/**
 * `nodeSkillFiles` over `<home>/run/skills`, where a root the engine has not materialised yet
 * lists as empty instead of failing the catalog: the next `reload()` picks the skills up.
 */
export function skillTreeFiles(root: string): SkillFiles {
  const files = nodeSkillFiles(root);
  return {
    list(dir: string): Promise<SkillFileEntry[]> {
      if (dir === "" && !existsSync(root)) return Promise.resolve([]);
      return files.list(dir);
    },
    read(path: string): Promise<Uint8Array> {
      return files.read(path);
    },
  };
}
