import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { definitions, ENTRY_SKILLS, toolName } from "@fctry/core";
import type { AnyCommandDefinition, ErrorBody } from "@fctry/core";
import { Client } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { INSTRUCTIONS, reloadSkills, skillCatalog } from "./build.ts";

const STDIO_MODULE = fileURLToPath(new URL("./stdio.ts", import.meta.url));

function skillMd(name: string, description: string, body: string): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
}

async function writeSkill(root: string, plugin: string, name: string, text: string): Promise<void> {
  await mkdir(join(root, plugin, name), { recursive: true });
  await writeFile(join(root, plugin, name, "SKILL.md"), text);
}

interface RpcCall {
  name: string;
  actor: string | undefined;
  input: unknown;
}

const GUARD_FAILED: ErrorBody = {
  code: "guard_failed",
  message: "No transition from building to validating",
  reasons: ["task has no worktree", "Proof criteria are frozen"],
};

describe("fctry MCP server over stdio", () => {
  let home: string;
  let skillsRoot: string;
  let rpc: Server;
  let client: Client;
  const calls: RpcCall[] = [];

  function answer(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let raw = "";
    for await (const chunk of req) raw += String(chunk);
    const name = (req.url ?? "").replace(/^\/api\/rpc\//, "");
    const actor = req.headers["x-fctry-actor"];
    calls.push({ name, actor: Array.isArray(actor) ? actor[0] : actor, input: JSON.parse(raw) });
    if (name === "settings.get") {
      answer(res, 200, {
        ok: true,
        result: {
          config: {
            port: 4780,
            herdr: { enabled: false, client: "herdr" },
            launchers: [],
            projectDefaults: { worktrees: true, autoLaunch: { reviewer: true, worker: false } },
          },
          home,
          version: "9.9.9",
          skillsRoot,
          entrySkillsDir: join(skillsRoot, "core"),
          herdr: { available: false, version: null },
          herdrApp: { available: false, version: null },
        },
      });
    } else if (name === "task.get") {
      answer(res, 200, { ok: true, result: { id: "B-1", stage: "building" } });
    } else if (name === "task.advance") {
      answer(res, 409, { ok: false, error: GUARD_FAILED });
    } else {
      answer(res, 404, { ok: false, error: { code: "not_found", message: `No command ${name}` } });
    }
  }

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "fctry-mcp-"));
    skillsRoot = join(home, "run", "skills");
    for (const name of ENTRY_SKILLS) {
      await writeSkill(
        skillsRoot,
        "core",
        name,
        skillMd(name, `Entry ${name}`, `Body of ${name}.`),
      );
    }
    await writeSkill(skillsRoot, "core", "build", skillMd("build", "Build a task", "Build it."));

    rpc = createServer((req, res) => void handle(req, res));
    rpc.listen(0, "127.0.0.1");
    await once(rpc, "listening");
    const { port } = rpc.address() as AddressInfo;

    const script = `import { runStdio } from ${JSON.stringify(STDIO_MODULE)}; await runStdio({ rpcUrl: process.env.FCTRY_TEST_RPC });`;
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    );
    client = new Client({ name: "fctry-test", version: "0.0.0" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ["--input-type=module", "--eval", script],
        env: { ...env, FCTRY_TEST_RPC: `http://127.0.0.1:${String(port)}/api/rpc` },
      }),
    );
  });

  afterAll(async () => {
    await client.close();
    rpc.close();
    await once(rpc, "close");
    await rm(home, { recursive: true, force: true });
  });

  it("reads the settings as actor agent and identifies as fctry", () => {
    expect(calls[0]).toEqual({ name: "settings.get", actor: "agent", input: {} });
    expect(client.getServerVersion()).toMatchObject({ name: "fctry", version: "9.9.9" });
  });

  it("tells the agent on initialize how to begin", () => {
    expect(client.getInstructions()).toBe(INSTRUCTIONS);
    expect(INSTRUCTIONS).toContain("skill://core/start/SKILL.md");
  });

  it("lists exactly the mcp tools that are not human-only, named with underscores", async () => {
    const { tools } = await client.listTools();
    const all: AnyCommandDefinition[] = Object.values(definitions);
    const expected = all
      .filter((definition) => definition.mcp && definition.human !== true)
      .map((definition) => toolName(definition.name));
    expect(tools.map((tool) => tool.name).sort()).toEqual(expected.sort());
    const humanOnly = all
      .filter((definition) => definition.human === true)
      .map((definition) => toolName(definition.name));
    expect(humanOnly).toContain("task_resolve");
    expect(tools.filter((tool) => humanOnly.includes(tool.name))).toEqual([]);
    const start = tools.find((tool) => tool.name === "task_start");
    expect(start?.inputSchema.properties).toHaveProperty("id");
  });

  it("describes every tool parameter and names tools as agents see them", async () => {
    const { tools } = await client.listTools();
    const undescribed = tools.flatMap((tool) =>
      Object.entries(tool.inputSchema.properties ?? {})
        .filter(([, property]) => !(property as { description?: string }).description)
        .map(([key]) => `${tool.name}.${key}`),
    );
    expect(undescribed).toEqual([]);
    const commandNames = new Set(Object.keys(definitions));
    const dotted = tools.flatMap((tool) =>
      (tool.description?.match(/\b[a-z]+\.[a-z][A-Za-z]*\b/g) ?? [])
        .filter((name) => commandNames.has(name))
        .map((name) => `${tool.name}: ${name}`),
    );
    expect(dotted).toEqual([]);
  });

  it("forwards the input unchanged and returns the result as one JSON text block", async () => {
    const result = await client.callTool({ name: "task_get", arguments: { id: "B-1" } });
    expect(result.isError).toBeFalsy();
    expect(result.content).toEqual([{ type: "text", text: '{"id":"B-1","stage":"building"}' }]);
    expect(calls.at(-1)).toEqual({ name: "task.get", actor: "agent", input: { id: "B-1" } });
  });

  it("reports an rpc error as isError with the code, message and one reason per line", async () => {
    const result = await client.callTool({ name: "task_advance", arguments: { id: "B-1" } });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([
      {
        type: "text",
        text: "guard_failed: No transition from building to validating\ntask has no worktree\nProof criteria are frozen",
      },
    ]);
  });

  it("offers entry skills without requiring arguments", async () => {
    const { prompts } = await client.listPrompts();
    expect(prompts.map((prompt) => prompt.name).sort()).toEqual([...ENTRY_SKILLS].sort());
    expect(prompts.find((prompt) => prompt.name === "pause")?.description).toBe("Entry pause");

    const without = await client.getPrompt({ name: "start" });
    expect(without.messages[0]?.content).toEqual({ type: "text", text: "Body of start." });
    const blank = await client.getPrompt({ name: "start", arguments: { args: " \n " } });
    expect(blank.messages).toEqual(without.messages);
  });

  it.each([
    ["continue", "B-14 Behebe den Timeout.\nTeste auch langsame Antworten."],
    ["continue", "B-14 reviewer Prüfe die Fehlerfälle, ändere nichts."],
    ["start", "B-1 reviewer"],
    ["pause", "Als Nächstes: `pnpm test` ausführen."],
  ] as const)("keeps the request separate from the %s skill: %s", async (name, args) => {
    const prompt = await client.getPrompt({ name, arguments: { args } });
    expect(prompt.messages).toEqual([
      {
        role: "user",
        content: { type: "text", text: `Body of ${name}.\n\n## User request\n\n${args}` },
      },
    ]);
  });

  it("serves the skill tree through the Skills extension and resources/read", async () => {
    const skills = new SkillsClient(client);
    expect(skills.supported).toBe(true);
    const listing = await skills.list();
    const uris = listing.skills.map((skill) => skill.uri);
    expect(uris).toContain("skill://core/start/SKILL.md");
    expect(uris).toContain("skill://core/build/SKILL.md");

    const read = await client.readResource({ uri: "skill://core/start/SKILL.md" });
    expect(read.contents[0]).toMatchObject({
      uri: "skill://core/start/SKILL.md",
      text: skillMd("start", "Entry start", "Body of start."),
    });
  });
});

describe("skill catalog reload", () => {
  it("starts empty before the tree exists and reports a changed list once skills appear", async () => {
    const home = await mkdtemp(join(tmpdir(), "fctry-mcp-reload-"));
    const root = join(home, "run", "skills");
    try {
      expect((await skillCatalog(root)).entries).toEqual([]);
      await writeSkill(root, "demo", "check", skillMd("check", "Check it", "Check."));
      const changes = await reloadSkills(root);
      expect(changes).toMatchObject({ added: ["skill://demo/check/SKILL.md"], listChanged: true });
      expect((await reloadSkills(root)).listChanged).toBe(false);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
