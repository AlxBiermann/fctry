import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  BUILTIN_GUARDS,
  CARD_TEMPLATES,
  COMMAND_NAMES,
  DEFAULT_LAUNCHERS,
  ENTRY_SKILLS,
  ERROR_CODES,
  definitionOf,
  pluginManifestSchema,
  processSchema,
  toolName,
} from "@fctry/core";
import type { Process } from "@fctry/core";

const root = dirname(fileURLToPath(import.meta.url));
const skillsDir = join(root, "skills");

const SKILLS = [
  "start",
  "pause",
  "continue",
  "plugins",
  "projects",
  "gate",
  "intake",
  "retro",
  "refine",
  "build",
  "fix",
  "validate",
  "review",
  "ship",
  "review-pr",
  "post-review",
  "maintain",
  "improve",
  "create-plugin",
];
const STOP_RULE =
  "Stop work only through `task_pause`, a finished stage, or an error reported with `error_report`.";

const readJson = (path: string): unknown => JSON.parse(readFileSync(join(root, path), "utf8"));
const manifest = pluginManifestSchema.parse(readJson("fctry-plugin.json"));
const processes: Process[] = (manifest.processes ?? []).map((path) =>
  processSchema.parse(readJson(path)),
);
const skillText = (name: string) => readFileSync(join(skillsDir, name, "SKILL.md"), "utf8");

/** The `key: value` lines of a SKILL.md frontmatter block. */
function frontmatter(text: string): Map<string, string> {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (match?.[1] === undefined) throw new Error("no frontmatter block");
  return new Map(
    match[1].split("\n").map((line) => {
      const at = line.indexOf(":");
      return [line.slice(0, at).trim(), line.slice(at + 1).trim()] as const;
    }),
  );
}

describe("core plugin", () => {
  it("lists every process file and names each by its file", () => {
    const files = readdirSync(join(root, "processes")).map((file) => `processes/${file}`);
    expect([...(manifest.processes ?? [])].sort()).toEqual(files.sort());
    expect(processes.map((process) => process.id)).toEqual(
      (manifest.processes ?? []).map((path) => path.slice("processes/".length, -".json".length)),
    );
    const prefixes = processes.map((process) => process.idPrefix);
    expect(new Set(prefixes).size).toBe(prefixes.length);
  });

  it("uses only built-in cards and guards", () => {
    for (const process of processes) {
      for (const stage of process.stages) {
        expect(CARD_TEMPLATES, `${process.id}/${stage.id}`).toContain(stage.card);
      }
      for (const transition of process.transitions) {
        for (const guard of transition.guards) {
          expect(BUILTIN_GUARDS, `${process.id} ${transition.from}`).toContain(guard);
        }
      }
    }
  });

  it("resolves every stage skill to a core skill directory that ends with the stop rule", () => {
    const refs = processes.flatMap((process) =>
      process.stages.flatMap((stage) => (stage.skill === null ? [] : [stage.skill])),
    );
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      const [plugin, name] = ref.split("/");
      expect(plugin, ref).toBe("core");
      expect(SKILLS, ref).toContain(name);
      const lines = skillText(name ?? "")
        .trimEnd()
        .split("\n");
      expect(lines.at(-1), ref).toBe(STOP_RULE);
    }
  });

  it("ships the launchers config.json starts with and approve-merge for maintain", () => {
    expect(manifest.launchers).toEqual(DEFAULT_LAUNCHERS);
    const action = manifest.actions?.find((candidate) => candidate.id === "approve-merge");
    expect(action).toMatchObject({
      appliesTo: { process: "core/maintain", stages: ["ready"] },
      via: "herdr",
      onSuccess: { prState: "merged" },
    });
  });

  it("has exactly the nineteen skills, each with a matching name and a description", () => {
    const dirs = readdirSync(skillsDir).filter((entry) =>
      statSync(join(skillsDir, entry)).isDirectory(),
    );
    expect(dirs.sort()).toEqual([...SKILLS].sort());
    for (const name of SKILLS) {
      const meta = frontmatter(skillText(name));
      expect(meta.get("name"), name).toBe(name);
      const description = meta.get("description") ?? "";
      expect(description, name).not.toBe("");
      // A YAML plain scalar cannot hold ": " or " #"; the skill catalog would fail to parse it.
      expect(description, name).not.toMatch(/: | #/);
    }
  });

  it("ships a skill directory for every entry skill", () => {
    for (const name of ENTRY_SKILLS) expect(SKILLS, name).toContain(name);
  });

  it("names only real MCP tools", () => {
    const groups = [...new Set(COMMAND_NAMES.map((name) => name.split(".")[0]))].join("|");
    const mentioned = new RegExp(`\\b(?:${groups})_[a-z_]+\\b`, "g");
    const tools = new Set(
      COMMAND_NAMES.filter((name) => definitionOf(name).mcp).map((name) => toolName(name)),
    );
    const files = [
      ...SKILLS.map((name) => join(name, "SKILL.md")),
      join("review", "references", "checklist.md"),
      join("create-plugin", "guide.md"),
    ];
    let seen = 0;
    for (const file of files) {
      for (const [tool] of readFileSync(join(skillsDir, file), "utf8").matchAll(mentioned)) {
        // An error code such as herdr_unavailable looks like a tool name; it is none.
        if ((ERROR_CODES as readonly string[]).includes(tool)) continue;
        seen += 1;
        expect(tools, `${file}: ${tool}`).toContain(tool);
      }
    }
    expect(seen).toBeGreaterThan(30);
  });
});
