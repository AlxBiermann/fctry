import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FctryError, toolName } from "@fctry/core";
import type { Brief, ErrorRecord, PluginSummary, PluginValidation, Task } from "@fctry/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { improveModule } from "../improve/index.ts";
import { tasksModule } from "../tasks/index.ts";
import { CORE_PLUGIN_DIR, SPEC, fixture, gitIn } from "../tasks/test-helpers.ts";
import type { Fixture } from "../tasks/test-helpers.ts";
import { pluginsModule } from "./index.ts";

const KNOWLEDGE_DIR = join(dirname(CORE_PLUGIN_DIR), "knowledge");
const DEPLOY = {
  space: "projects/demo",
  folder: "deploy",
  title: "Deploy with Coolify",
  body: "Wir deployen über Coolify auf Hetzner.",
  tags: ["deploy"],
};
const DEPLOY_ID = "projects/demo/deploy/deploy-with-coolify";

interface Meta {
  id: string;
  space: string;
  folder: string;
  title: string;
  tags: string[];
  source: string | null;
  created: string;
  updated: string;
  by: string | null;
}
interface Entry extends Meta {
  body: string;
  file: string;
}
interface Search {
  matched: "all" | "any";
  results: { id: string; title: string; snippet: string; marks: [number, number][] }[];
}
interface Space {
  id: string;
  kind: string;
  title: string;
  registered: boolean;
  entries: number;
  folders: { path: string; entries: number }[];
}

let f: Fixture;
let root: string;

beforeEach(async () => {
  f = await fixture([tasksModule, improveModule, pluginsModule]);
  root = join(f.home, "knowledge");
  await f.call("project.add", { path: f.repo });
});

afterEach(async () => {
  await f.cleanup();
});

async function refusal(promise: Promise<unknown>): Promise<FctryError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof FctryError) return error;
    throw error;
  }
  throw new Error("expected the call to be refused");
}

const approve = () => f.call<PluginSummary>("plugin.approve", { id: "knowledge" }, "ui");
const search = (input: Record<string, unknown>) =>
  f.call<Search>("knowledge.search", input, "agent");
const ids = (found: Search) => found.results.map((result) => result.id);

describe("the knowledge plugin", () => {
  it("ships beside the core plugin, valid and waiting for approval", async () => {
    const listed = await f.call<PluginSummary[]>("plugin.list", {});
    expect(listed.find((plugin) => plugin.id === "knowledge")).toMatchObject({
      scope: "global",
      state: "needs_approval",
    });
    expect(await f.call<PluginValidation>("plugin.validate", { path: KNOWLEDGE_DIR })).toEqual({
      ok: true,
      problems: [],
    });
  });

  it("writes an entry as a Markdown file and finds it by words, prefixes and without diacritics", async () => {
    expect(await approve()).toMatchObject({ state: "enabled" });
    expect(readFileSync(join(f.home, "run", "entry-skills.json"), "utf8")).toBe('["knowledge"]\n');
    const added = await f.call<Entry>("knowledge.add", DEPLOY, "agent");
    expect(added).toMatchObject({ id: DEPLOY_ID, by: "agent", folder: "deploy", source: null });
    expect(added.created).toBe(added.updated);
    const file = join(root, "projects/demo/deploy/deploy-with-coolify.md");
    expect(added.file).toBe(file);
    expect(readFileSync(file, "utf8").startsWith('---\ntitle: "Deploy with Coolify"\n')).toBe(true);

    const found = await search({ query: "coolify deploy", project: "demo" });
    expect(found.matched).toBe("all");
    const first = found.results[0];
    expect(first?.id).toBe(DEPLOY_ID);
    expect(first?.marks.map(([start, end]) => first.snippet.slice(start, end))).toEqual([
      "deployen",
      "Coolify",
    ]);
    expect(ids(await search({ query: "uber hetz" }))).toEqual([DEPLOY_ID]);
    expect((await f.call<Entry>("knowledge.get", { id: DEPLOY_ID }, "agent")).body).toBe(
      DEPLOY.body,
    );
  });

  it("refuses a second entry of the same name, appends, and lets only a human delete", async () => {
    await approve();
    await f.call("knowledge.add", DEPLOY, "agent");
    const twice = await refusal(f.call("knowledge.add", DEPLOY, "agent"));
    expect(twice.code).toBe("conflict");
    expect(twice.message).toBe(
      `An entry ${DEPLOY_ID} already exists. Change it with knowledge_update or pick another title.`,
    );

    await f.call("knowledge.update", { id: DEPLOY_ID, append: "Port 8000." }, "agent");
    const entry = await f.call<Entry>("knowledge.get", { id: DEPLOY_ID }, "agent");
    expect(entry.body).toBe(`${DEPLOY.body}\n\nPort 8000.`);
    expect(entry.title).toBe(DEPLOY.title);

    const byAgent = await refusal(f.call("knowledge.delete", { id: DEPLOY_ID }, "agent"));
    expect(byAgent.code).toBe("forbidden_actor");
    expect(existsSync(entry.file)).toBe(true);
    expect(await f.call("knowledge.delete", { id: DEPLOY_ID }, "ui")).toEqual({
      id: DEPLOY_ID,
      deleted: true,
    });
    expect(existsSync(entry.file)).toBe(false);
    expect(existsSync(join(root, "projects/demo/deploy"))).toBe(false);
    expect(existsSync(join(root, "projects/demo"))).toBe(true);
    expect(await f.call<ErrorRecord[]>("error.list", {})).toEqual([]);
  });

  it("follows files written, changed and removed by hand", async () => {
    await approve();
    const file = join(root, "shared/me/editor.md");
    writeFileSync(file, "# Editor\n\nIch nutze Helix.");
    const found = await search({ query: "helix" });
    expect(found.results.map((result) => [result.id, result.title])).toEqual([
      ["shared/me/editor", "Editor"],
    ]);

    // An update keeps the frontmatter lines this plugin does not write.
    writeFileSync(file, "---\naliases: [hx]\ntitle: Editor\n---\n\nIch nutze Helix.\n");
    const updated = await f.call<Entry>(
      "knowledge.update",
      { id: "shared/me/editor", tags: ["tools"] },
      "ui",
    );
    expect(updated).toMatchObject({ title: "Editor", tags: ["tools"], by: "ui" });
    const text = readFileSync(file, "utf8");
    expect(text).toContain("\naliases: [hx]\n---\n\nIch nutze Helix.\n");
    expect(text).toContain("\ntags: [tools]\n");

    rmSync(file);
    expect(ids(await search({ query: "helix" }))).toEqual([]);
  });

  it("keeps a search inside its space or project and falls back to any word", async () => {
    await approve();
    const other = join(f.root, "other");
    execFileSync("git", ["init", "-q", "-b", "main", other]);
    gitIn(other, "config", "user.email", "test@example.com");
    gitIn(other, "config", "user.name", "Test");
    writeFileSync(join(other, "README.md"), "other\n");
    gitIn(other, "add", ".");
    gitIn(other, "commit", "-q", "-m", "init");
    await f.call("project.add", { path: other });

    await f.call("knowledge.add", DEPLOY, "agent");
    await f.call("knowledge.add", { ...DEPLOY, space: "projects/other" }, "agent");
    await f.call(
      "knowledge.add",
      { space: "shared/me", title: "Hosting", body: "Coolify is my favourite." },
      "agent",
    );

    expect(ids(await search({ query: "coolify", space: "shared/me" }))).toEqual([
      "shared/me/hosting",
    ]);
    expect(ids(await search({ query: "coolify", project: "demo" })).sort()).toEqual([
      DEPLOY_ID,
      "shared/me/hosting",
    ]);
    const any = await search({ query: "zzz coolify", project: "demo" });
    expect(any.matched).toBe("any");
    expect(ids(any)).toContain(DEPLOY_ID);
    expect(
      (await refusal(search({ query: "coolify", project: "demo", space: "shared/me" }))).message,
    ).toBe("Give space or project, not both.");
  });

  it("shows the spaces with their folders and creates and removes shared ones", async () => {
    await approve();
    await f.call("knowledge.add", DEPLOY, "agent");
    await f.call("knowledge.add", { space: "shared/me", title: "Editor", body: "Helix." }, "ui");
    const { spaces, entries } = await f.call<{ root: string; entries: number; spaces: Space[] }>(
      "knowledge.spaces",
      {},
      "agent",
    );
    expect(entries).toBe(2);
    expect(spaces.map((space) => [space.id, space.kind])).toEqual([
      ["projects/demo", "repository"],
      ["shared/me", "user"],
      ["shared/organisation", "organisation"],
    ]);
    expect(spaces[0]).toMatchObject({
      registered: true,
      entries: 1,
      folders: [{ path: "deploy", entries: 1 }],
    });

    const acme = await f.call<Space>(
      "knowledge.space",
      { id: "acme", title: "Acme GmbH", kind: "organisation" },
      "agent",
    );
    expect(acme).toMatchObject({ id: "shared/acme", title: "Acme GmbH", kind: "organisation" });
    expect(JSON.parse(readFileSync(join(root, "shared/acme/space.json"), "utf8"))).toEqual({
      title: "Acme GmbH",
      kind: "organisation",
      description: "",
    });

    const full = await refusal(f.call("knowledge.space-remove", { id: "me" }, "ui"));
    expect(full.code).toBe("conflict");
    expect(full.message).toBe("Space shared/me has 1 entry. Delete it first.");
    expect(await f.call("knowledge.space-remove", { id: "acme" }, "ui")).toEqual({
      id: "shared/acme",
      removed: true,
    });
    expect(existsSync(join(root, "shared/acme"))).toBe(false);
  });

  it("refuses an unregistered project, a bad folder, an oversized body and an id that leaves the root", async () => {
    await approve();
    mkdirSync(join(root, "projects/ghost"), { recursive: true });
    const add = (input: Record<string, unknown>) =>
      refusal(f.call("knowledge.add", { ...DEPLOY, ...input }, "agent"));
    const ghost = await add({ space: "projects/ghost" });
    expect([ghost.code, ghost.message]).toEqual([
      "not_found",
      "Project ghost is not registered. See knowledge_spaces for the spaces.",
    ]);
    expect((await add({ space: "shared/nowhere" })).code).toBe("not_found");
    expect((await add({ folder: "Deploy" })).code).toBe("invalid_input");
    expect((await add({ body: "x".repeat(100_001) })).code).toBe("invalid_input");
    expect((await add({ space: "shared/../projects" })).code).toBe("invalid_input");
    expect((await refusal(f.call("knowledge.get", { id: "shared/../x" }, "agent"))).code).toBe(
      "invalid_input",
    );
    expect(
      (await refusal(f.call("knowledge.get", { id: "shared/me/nothing" }, "agent"))).code,
    ).toBe("not_found");
    expect(existsSync(join(root, "projects/ghost/deploy"))).toBe(false);
    expect(await f.call<ErrorRecord[]>("error.list", {})).toEqual([]);
  });

  it("tells every started task that the knowledge base exists, while it is enabled", async () => {
    await approve();
    await f.call("knowledge.add", DEPLOY, "agent");
    const start = async (title: string) => {
      const task = await f.call<Task>("task.create", {
        project: "demo",
        kind: "build",
        title,
        spec: SPEC,
      });
      return f.call<Brief>("task.start", { id: task.id }, "agent");
    };
    const { notes } = await start("First");
    expect(notes.map((note) => note.plugin)).toEqual(["knowledge"]);
    expect(notes[0]?.text).toContain("projects/demo holds 1 entry about this project");
    expect(notes[0]?.text).toContain('knowledge_search (query, project "demo")');
    expect(notes[0]?.text).toContain("knowledge_add in space projects/demo");

    await f.call("plugin.disable", { id: "knowledge" });
    expect((await start("Second")).notes).toEqual([]);
  });

  it("names only real MCP tools in its skills and tool descriptions", async () => {
    await approve();
    const commands = f.engine.commands.list().filter((command) => command.pluginId === "knowledge");
    const tools = new Set(
      commands
        .filter((command) => command.definition.mcp)
        .map((command) => toolName(command.definition.name)),
    );
    const texts = new Map(
      commands.map((command) => [command.definition.name, command.definition.description]),
    );
    for (const name of ["knowledge", "lookup", "ingest"]) {
      const skill = readFileSync(join(KNOWLEDGE_DIR, "skills", name, "SKILL.md"), "utf8");
      // A YAML plain scalar cannot hold ": " or " #"; the skill catalog would fail to parse it.
      expect(/^description: (.*)$/m.exec(skill)?.[1], name).not.toMatch(/: | #/);
      texts.set(`skills/${name}`, skill);
    }
    let seen = 0;
    for (const [where, text] of texts) {
      for (const [tool] of text.matchAll(/\bknowledge_[a-z-]+/g)) {
        seen += 1;
        expect(tools, `${where}: ${tool}`).toContain(tool);
      }
    }
    expect(seen).toBeGreaterThan(20);
  });
});
