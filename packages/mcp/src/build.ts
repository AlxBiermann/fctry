import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  ENTRY_SKILLS,
  errorBodySchema,
  formatErrorBody,
  isFctryError,
  toolName,
} from "@fctry/core";
import type { AnyCommandDefinition } from "@fctry/core";
import { McpServer } from "@modelcontextprotocol/server";
import type {
  CallToolResult,
  GetPromptResult,
  StandardSchemaWithJSON,
} from "@modelcontextprotocol/server";
import { SkillCatalog } from "@modelcontextprotocol/server/ext/skills";
import type { SkillCatalogChanges } from "@modelcontextprotocol/server/ext/skills";
import { z } from "zod";
import { skillTreeFiles } from "./skill-files.ts";
import type { BuildServer, BuildServerOptions } from "./types.ts";

/** One catalog per skills root, shared by every server built over it, so one `reload()` serves all. */
const catalogs = new Map<string, Promise<SkillCatalog>>();

/** The Skills extension catalog over `<home>/run/skills` (`skill://<pluginId>/<skillName>/SKILL.md`). */
export function skillCatalog(skillsRoot: string): Promise<SkillCatalog> {
  let catalog = catalogs.get(skillsRoot);
  if (catalog === undefined) {
    catalog = SkillCatalog.load(skillTreeFiles(skillsRoot));
    catalogs.set(skillsRoot, catalog);
    catalog.catch(() => catalogs.delete(skillsRoot));
  }
  return catalog;
}

/**
 * Rescans `skillsRoot` after the engine rewrote it. When `listChanged` is true, the daemon calls
 * `handler.notify.resourcesChanged()`; connected stdio servers are notified by the SDK.
 */
export async function reloadSkills(skillsRoot: string): Promise<SkillCatalogChanges> {
  const catalog = await skillCatalog(skillsRoot);
  return catalog.reload();
}

/**
 * The tool's input as the definition describes it, forwarded unparsed: the command registry parses
 * it once, so MCP reports invalid input as `invalid_input: <path>: <message>` like every surface.
 */
function forwardedInput(definition: AnyCommandDefinition): StandardSchemaWithJSON {
  return {
    "~standard": {
      version: 1,
      vendor: "fctry",
      validate: (value: unknown) => ({ value: value ?? {} }),
      jsonSchema: definition.input["~standard"].jsonSchema,
    },
  };
}

/** `<code>: <message>` and one reason per line, for an error thrown by `invoke`. */
function errorText(error: unknown): string {
  if (isFctryError(error)) return formatErrorBody(error.toBody());
  const body = errorBodySchema.safeParse(error);
  if (body.success) return formatErrorBody(body.data);
  const message = error instanceof Error ? error.message : String(error);
  return formatErrorBody({ code: "internal", message });
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

interface EntrySkillText {
  description: string;
  body: string;
}

/** An entry skill's `description` and its Markdown body without the frontmatter. */
async function readEntrySkill(dir: string, name: string): Promise<EntrySkillText> {
  const text = await readFile(join(dir, name, "SKILL.md"), "utf8");
  const match = FRONTMATTER.exec(text);
  const frontmatter = match?.[1] ?? "";
  const description = /^description:[ \t]*(.*)$/m.exec(frontmatter)?.[1]?.trim() ?? "";
  return {
    description: description.replace(/^(["'])(.*)\1$/, "$2"),
    body: (match === null ? text : text.slice(match[0].length)).trim(),
  };
}

const promptArgs = z.object({
  args: z.string().optional().describe("The arguments of the entry skill"),
});

/** The text of prompt `name`: the entry skill's body and the line `Arguments: <args>`. */
function promptText(body: string, args: string | undefined): string {
  return `${body}\n\nArguments: ${args ?? ""}`.trimEnd();
}

/** What `initialize` tells an agent about fctry and how to begin. */
export const INSTRUCTIONS = [
  "fctry is the local software factory: work lives in tasks (ids like B-14) that move through the stages of a process when the guards of a transition pass.",
  "To begin, read the start skill skill://core/start/SKILL.md (as a resource, with skill_read or as the prompt start) and follow it.",
  "Every work step on a task begins with task_start; it returns the brief with the skill of the stage to follow. Resume paused work with task_continue.",
  "A failed call answers <code>: <message> and one reason per line: on guard_failed fix the reasons, on invalid_input fix the arguments, on conflict or forbidden_actor stop and report.",
].join("\n");

/** A definition offered as a tool: an MCP command that agents may call. */
const isTool = (definition: AnyCommandDefinition): boolean =>
  definition.mcp && definition.human !== true;

/** `text` with each command name of `tools` (`task.create`) as its tool name (`task_create`). */
function withToolNames(text: string, tools: ReadonlySet<string>): string {
  return text.replace(/\b[a-z]+\.[a-z][A-Za-z]*\b/g, (name) =>
    tools.has(name) ? toolName(name) : name,
  );
}

export const buildServer: BuildServer = async (opts: BuildServerOptions) => {
  const server = new McpServer(
    { name: "fctry", version: opts.version },
    { instructions: INSTRUCTIONS },
  );

  const tools = Object.values(opts.definitions).filter(isTool);
  const names = new Set(tools.map((definition) => definition.name));
  for (const definition of tools) {
    server.registerTool(
      toolName(definition.name),
      {
        description: withToolNames(definition.description, names),
        inputSchema: forwardedInput(definition),
      },
      async (input): Promise<CallToolResult> => {
        try {
          const result = await opts.invoke(definition.name, input);
          return { content: [{ type: "text", text: JSON.stringify(result ?? null) }] };
        } catch (error) {
          return { content: [{ type: "text", text: errorText(error) }], isError: true };
        }
      },
    );
  }

  const entries: (readonly [string, EntrySkillText])[] = await Promise.all(
    ENTRY_SKILLS.map(
      async (name) => [name, await readEntrySkill(opts.entrySkillsDir, name)] as const,
    ),
  );
  for (const id of opts.pluginEntrySkills) {
    try {
      entries.push([id, await readEntrySkill(join(opts.skillsRoot, id), id)]);
    } catch {
      // The tree may be mid-rewrite; the prompt is back with the next server built.
    }
  }
  for (const [name, skill] of entries) {
    server.registerPrompt(
      name,
      { description: skill.description, argsSchema: promptArgs },
      ({ args }): GetPromptResult => ({
        description: skill.description,
        messages: [{ role: "user", content: { type: "text", text: promptText(skill.body, args) } }],
      }),
    );
  }

  (await skillCatalog(opts.skillsRoot)).attach(server);
  return server;
};
