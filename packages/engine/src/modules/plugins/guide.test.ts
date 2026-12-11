import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { FctryError } from "@fctry/core";
import type {
  FactoryEvent,
  GateRun,
  GateView,
  PluginDetail,
  PluginValidation,
  Task,
} from "@fctry/core";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gateModule } from "../gate/index.ts";
import { tasksModule } from "../tasks/index.ts";
import { CORE_PLUGIN_DIR, SPEC, fixture } from "../tasks/test-helpers.ts";
import type { Fixture } from "../tasks/test-helpers.ts";
import { pluginsModule } from "./index.ts";

/**
 * Keeps `plugins/core/skills/create-plugin/guide.md` true: its complete examples (fenced blocks
 * with `example=<id> file=<path>` in the info string) are scaffolded, written, type-checked,
 * validated, approved, loaded and run, and every member and field of the SDK types is named in
 * it, so an addition to the SDK fails here until the guide documents it.
 */

const GUIDE = join(CORE_PLUGIN_DIR, "skills", "create-plugin", "guide.md");
const SDK_TYPES = resolve(CORE_PLUGIN_DIR, "../../packages/plugin-sdk/plugin-sdk.d.ts");
const TSC = resolve(CORE_PLUGIN_DIR, "../../node_modules/typescript/bin/tsc");
const guide = readFileSync(GUIDE, "utf8");

/** The example plugins of the guide: plugin id to file path to content. */
function examples(): Map<string, Map<string, string>> {
  const found = new Map<string, Map<string, string>>();
  for (const match of guide.matchAll(
    /^```[a-z]+ example=([a-z][a-z0-9-]*) file=(\S+)\n([\s\S]*?)^```$/gm,
  )) {
    const [, id = "", path = "", content = ""] = match;
    const files = found.get(id) ?? new Map<string, string>();
    files.set(path, content);
    found.set(id, files);
  }
  return found;
}

let f: Fixture;

beforeEach(async () => {
  f = await fixture([tasksModule, pluginsModule, gateModule]);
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

/**
 * The guide's procedure for one example: scaffold, replace the skeleton by the example's files
 * (keeping the SDK types and jsconfig.json), type-check, validate, approve as the human.
 */
async function install(id: string): Promise<PluginDetail> {
  const files = examples().get(id);
  if (files === undefined) throw new Error(`The guide has no example ${id}`);
  const scaffold = await f.call<{ path: string; files: string[] }>("plugin.scaffold", {
    id,
    with: ["server"],
  });
  for (const file of scaffold.files) {
    if (file !== "fctry-plugin-sdk.d.ts" && file !== "jsconfig.json") {
      rmSync(join(scaffold.path, file));
    }
  }
  rmSync(join(scaffold.path, "skills"), { recursive: true, force: true });
  for (const [path, content] of files) {
    const target = join(scaffold.path, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  if ([...files.keys()].some((path) => path.endsWith(".mjs"))) {
    // Throws with tsc's report when the example does not type-check against the SDK.
    execFileSync(process.execPath, [TSC, "-p", join(scaffold.path, "jsconfig.json")], {
      encoding: "utf8",
    });
  }
  expect(await f.call<PluginValidation>("plugin.validate", { path: scaffold.path })).toEqual({
    ok: true,
    problems: [],
  });
  expect((await refusal(f.engine.invoke("plugin.enable", { id }, "agent"))).code).toBe(
    "forbidden_actor",
  );
  await f.call("plugin.approve", { id });
  const detail = await f.call<PluginDetail>("plugin.get", { id });
  expect(detail).toMatchObject({ state: "enabled", error: null, approvalReason: null });
  return detail;
}

describe("the guide's examples", () => {
  it("has the four complete examples", () => {
    expect([...examples().keys()].sort()).toEqual(["capture", "protect", "security", "tracker"]);
  });

  it("tracker imports a feed as tasks once, follows renames and keeps its schedule", async () => {
    let items = [
      { id: 1, title: "Login fails on Safari", body: "Steps ...", url: "https://t.example/1" },
      { id: "ABC-2", title: "Export as CSV" },
    ];
    const seen: (string | undefined)[] = [];
    const server = createServer((request, response) => {
      seen.push(request.headers.authorization);
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(items));
    });
    const listening = Promise.withResolvers<undefined>();
    server.listen(0, "127.0.0.1", () => {
      listening.resolve(undefined);
    });
    await listening.promise;
    try {
      const { port } = server.address() as AddressInfo;
      const detail = await install("tracker");
      expect(detail.jobs).toMatchObject([{ id: "sync", everyMinutes: 15, lastRunAt: null }]);
      expect(detail.buttons).toMatchObject([
        { command: "tracker.sync-now", title: "Sync now", available: true },
      ]);

      await f.call("plugin.configure", {
        id: "tracker",
        project: "demo",
        values: { feedUrl: `http://127.0.0.1:${String(port)}/items` },
      });
      await f.call("plugin.configure", { id: "tracker", values: { token: "s3cret" } });
      const run = async () => {
        const job = await f.call<{ lastError: string | null }>("plugin.run", {
          id: "tracker",
          job: "sync",
        });
        expect(job.lastError).toBeNull();
      };
      const tasks = () => f.engine.store.tasks.list({ projectId: "demo" });

      await run();
      expect(seen).toEqual(["Bearer s3cret"]);
      expect(tasks().map((task: Task) => [task.process_id, task.stage, task.title])).toEqual([
        ["core/refine", "inbox", "Login fails on Safari"],
        ["core/refine", "inbox", "Export as CSV"],
      ]);
      expect(tasks()[1]?.ticket).toEqual({
        source: "tracker",
        externalId: "ABC-2",
        title: "Export as CSV",
        body: "",
      });
      expect(await f.call("tracker.status", {}, "agent")).toMatchObject({ created: 2 });
      expect(await f.call("tracker.sync-now", {}, "ui")).toEqual({ message: "Synced." });

      items = [{ ...items[0], title: "Login fails on Safari 18" }, items[1]] as typeof items;
      await run();
      expect(tasks().map((task: Task) => task.title)).toEqual([
        "Login fails on Safari 18",
        "Export as CSV",
      ]);
      expect(await f.call("tracker.status", {}, "agent")).toMatchObject({ created: 0 });

      await f.call("plugin.configure", { id: "tracker", values: { intervalMinutes: 0 } });
      const after = await f.call<PluginDetail>("plugin.get", { id: "tracker" });
      expect(after.jobs).toMatchObject([{ id: "sync", everyMinutes: 0, nextRunAt: null }]);
    } finally {
      server.close();
    }
  });

  it("protect fails the gate on a private key and on a protected path", async () => {
    await install("protect");
    expect(f.engine.gateChecks.list("demo").map((check) => check.id)).toEqual([
      "protect:private-keys",
      "protect:protected-paths",
    ]);
    const { id } = await f.call<{ id: string }>("task.create", {
      project: "demo",
      process: "core/build",
      title: "Touch the CI",
      spec: SPEC,
    });
    await f.call("task.start", { id }, "agent");
    const worktree = f.engine.store.tasks.get(id)?.worktree_path ?? "";
    mkdirSync(join(worktree, ".github"));
    writeFileSync(join(worktree, ".github", "ci.yml"), "on: push\n");
    writeFileSync(join(worktree, "deploy.pem"), "-----BEGIN OPENSSH PRIVATE KEY-----\n");

    await f.call<GateRun>("gate.run", { id });
    const view = await f.call<GateView>("gate.get", { id, wait: true });
    const check = (name: string) => view.run?.checks.find((one) => one.id === name);
    expect(check("protect:private-keys")).toMatchObject({ status: "fail" });
    expect(check("protect:protected-paths")).toMatchObject({
      status: "fail",
      lines: [".github/ci.yml is protected"],
    });
  });

  it("capture creates a task for a human and refuses an agent", async () => {
    await install("capture");
    const input = {
      project: "demo",
      title: "Try the new parser",
      body: "From the standup",
      area: "refine",
      urgent: true,
    };
    expect((await refusal(f.engine.invoke("capture.add", input, "agent"))).code).toBe(
      "forbidden_actor",
    );
    const created = await f.call<{ id: string; area: string }>("capture.add", input, "ui");
    expect(created).toMatchObject({ area: "refine" });
    expect(f.engine.store.tasks.get(created.id)).toMatchObject({
      process_id: "core/refine",
      priority: 1,
    });
    expect(await f.call("capture.recent", {}, "ui")).toMatchObject([{ id: created.id }]);
    expect(
      (await refusal(f.engine.invoke("capture.add", { ...input, title: " " }, "ui"))).message,
    ).toContain("Give the task a title.");
  });

  it("security adds its process and skill and inserts the guarded audit stage into Build", async () => {
    const detail = await install("security");
    expect(detail.processes).toEqual(["security/security"]);
    expect(detail.skills).toEqual(["fix"]);
    const build = f.engine.processes.effective("demo", "core/build");
    const audit = build.transitions.find((transition) => transition.from === "audit");
    expect(audit).toMatchObject({ to: "reviewing", guards: ["security:audit-clean"] });
    expect(f.engine.guards.has("security:audit-clean")).toBe(true);
    const { id } = await f.call<{ id: string }>("task.create", {
      project: "demo",
      process: "security/security",
      title: "Bump the TLS library",
    });
    expect(id).toBe("S-1");
    const events: FactoryEvent[] = f.engine.store.events.listByTask(id, 0);
    expect(events.map((event) => event.type)).toContain("task.created");
  });
});

describe("the guide's coverage of the SDK", () => {
  const source = ts.createSourceFile(
    "plugin-sdk.d.ts",
    readFileSync(SDK_TYPES, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const declarations = new Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>();
  source.forEachChild(function visit(node) {
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
      declarations.set(node.name.text, node);
    }
    node.forEachChild(visit);
  });

  /** The member paths of a type: `settings.get` for a member of a member's type literal. */
  function members(node: ts.Node, prefix = ""): string[] {
    if (ts.isInterfaceDeclaration(node) || ts.isTypeLiteralNode(node)) {
      return node.members.flatMap((member) => {
        if (member.name === undefined || !ts.isIdentifier(member.name)) return [];
        const path = `${prefix}${member.name.text}`;
        const nested =
          ts.isPropertySignature(member) && member.type !== undefined
            ? members(member.type, `${path}.`)
            : [];
        return [path, ...nested];
      });
    }
    if (ts.isTypeAliasDeclaration(node)) return members(node.type, prefix);
    if (ts.isUnionTypeNode(node) || ts.isIntersectionTypeNode(node)) {
      return node.types.flatMap((type) => members(type, prefix));
    }
    if (ts.isParenthesizedTypeNode(node)) return members(node.type, prefix);
    if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName) && prefix === "") {
      const target = declarations.get(node.typeName.text);
      return target === undefined ? [] : members(target, prefix);
    }
    return [];
  }

  /** Every inline code span of the guide; a name counts as documented when one holds it as a word. */
  const spans = (guide.match(/`[^`\n]+`/g) ?? []).join("\n");
  const mentioned = (path: string) =>
    new RegExp(`(?<![\\w.])${path.replaceAll(".", "\\.")}(?!\\w)`).test(spans);

  it.each([
    "PluginServerApi",
    "PluginUiHost",
    "PluginElementProps",
    "PluginManifest",
    "PluginSetting",
    "PluginAction",
    "PluginCommand",
    "GuardContext",
    "GateContext",
    "GateCheckOutcome",
    "PluginJobContext",
    "PluginJob",
    "BriefNoteContext",
    "FactoryEvent",
    "PluginSignal",
  ])("names every member of %s", (name) => {
    const declaration = declarations.get(name);
    if (declaration === undefined) throw new Error(`plugin-sdk.d.ts has no ${name}`);
    const paths = [...new Set(members(declaration))];
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.filter((path) => !mentioned(path))).toEqual([]);
  });

  it("names every event type", () => {
    const declaration = declarations.get("EventType");
    if (declaration === undefined || !ts.isTypeAliasDeclaration(declaration)) {
      throw new Error("plugin-sdk.d.ts has no EventType");
    }
    const types = ts.isUnionTypeNode(declaration.type)
      ? declaration.type.types.flatMap((type) =>
          ts.isLiteralTypeNode(type) && ts.isStringLiteral(type.literal) ? [type.literal.text] : [],
        )
      : [];
    expect(types.length).toBeGreaterThan(30);
    expect(types.filter((type) => !mentioned(type))).toEqual([]);
  });
});
