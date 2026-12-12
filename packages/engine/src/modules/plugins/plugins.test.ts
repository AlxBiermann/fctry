import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { FctryError, isEventType } from "@fctry/core";
import type { Brief, PluginDetail, PluginSummary, PluginValidation, Task } from "@fctry/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEngine, settled, skillsRoot } from "../../engine.ts";
import type { Engine } from "../../types.ts";
import { tasksModule } from "../tasks/index.ts";
import { CORE_PLUGIN_DIR, SPEC, fixture, gitIn } from "../tasks/test-helpers.ts";
import type { Fixture } from "../tasks/test-helpers.ts";
import { APPROVAL_REQUIRED, hostOf, pluginsModule } from "./index.ts";

let f: Fixture;

beforeEach(async () => {
  f = await fixture([tasksModule, pluginsModule]);
});

afterEach(async () => {
  await f.cleanup();
});

function writePlugin(dir: string, files: Record<string, unknown>): string {
  for (const [path, content] of Object.entries(files)) {
    const target = join(dir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(
      target,
      typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`,
    );
  }
  return dir;
}

function manifest(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { schema: 1, id, name: id, version: "0.1.0", ...extra };
}

async function refusal(promise: Promise<unknown>): Promise<FctryError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof FctryError) return error;
    throw error;
  }
  throw new Error("expected the call to be refused");
}

function newRepo(name: string): string {
  const repo = join(f.root, name);
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  gitIn(repo, "config", "user.email", "test@example.com");
  gitIn(repo, "config", "user.name", "Test");
  writeFileSync(join(repo, "README.md"), `${name}\n`);
  gitIn(repo, "add", ".");
  gitIn(repo, "commit", "-q", "-m", "init");
  return repo;
}

const localProcess = {
  schema: 1,
  id: "local",
  kind: "local",
  title: "Local",
  idPrefix: "L",
  worktree: "none",
  limits: { maxFixRounds: 2, maxRedRounds: 3 },
  detailTabs: ["ticket", "activity"],
  stages: [
    { id: "inbox", title: "Inbox", card: "ticket", skill: null, driver: "human" },
    { id: "done", title: "Done", card: "done", skill: null, terminal: true },
  ],
  transitions: [{ from: "inbox", to: "done", guards: [] }],
};

describe("scaffold, validate and approval", () => {
  it("validates a scaffolded plugin, refuses an agent, loads after approval and resets on edit", async () => {
    const scaffold = await f.call<{ path: string; files: string[] }>("plugin.scaffold", {
      id: "demo",
      with: ["process", "server", "ui"],
    });
    expect(scaffold.path).toBe(join(f.home, "plugins", "demo"));
    expect(scaffold.files).toEqual([
      "fctry-plugin-sdk.d.ts",
      "fctry-plugin.json",
      "jsconfig.json",
      "processes/demo.json",
      "server.mjs",
      "skills/demo/SKILL.md",
      "ui.mjs",
    ]);
    expect(await f.call<PluginValidation>("plugin.validate", { path: scaffold.path })).toEqual({
      ok: true,
      problems: [],
    });

    const listed = await f.call<PluginSummary[]>("plugin.list", {});
    expect(listed.find((plugin) => plugin.id === "demo")).toMatchObject({
      state: "needs_approval",
      needsApproval: true,
      enabled: false,
    });

    const refused = await refusal(f.engine.invoke("plugin.enable", { id: "demo" }, "agent"));
    expect(refused.code).toBe("forbidden_actor");
    expect(refused.message).toBe(
      "This plugin runs code or shell commands, or changes a process. A human approves it on the Plugins page.",
    );
    expect(APPROVAL_REQUIRED).toBe(refused.message);
    expect((await refusal(f.engine.invoke("plugin.approve", { id: "demo" }, "agent"))).code).toBe(
      "forbidden_actor",
    );
    expect(f.engine.guards.has("demo:ready")).toBe(false);

    const approved = await f.call<PluginSummary>("plugin.approve", { id: "demo" }, "ui");
    expect(approved).toMatchObject({ state: "enabled", enabled: true, approved: true });
    expect(f.engine.guards.has("demo:ready")).toBe(true);
    const demoProcess = f.engine.processes.list().find((info) => info.ref === "demo/demo");
    expect(demoProcess?.process.kind).toBe("build");
    expect(existsSync(join(skillsRoot(f.home), "demo", "demo", "SKILL.md"))).toBe(true);
    expect(f.engine.store.events.list({ types: ["plugin.loaded"] }).at(-1)?.data).toEqual({
      pluginId: "demo",
      version: "0.1.0",
    });
    // The scaffolded command works and calls back into its kv.
    expect(await f.call("demo.mark-ready", { id: "D-1" }, "agent")).toEqual({
      id: "D-1",
      ready: true,
    });
    expect(f.engine.store.pluginKv.get("demo", "ready:D-1")).toBe(true);

    appendFileSync(join(scaffold.path, "server.mjs"), "\n// edited after approval\n");
    const detail = await f.call<PluginDetail>("plugin.get", { id: "demo" });
    expect(detail).toMatchObject({ approved: false, state: "needs_approval", enabled: true });
    const server = detail.files.find((file) => file.path === "server.mjs");
    expect(server?.size).toBe(readFileSync(join(scaffold.path, "server.mjs")).length);
    expect(detail.processes).toEqual(["demo/demo"]);
    expect(detail.skills).toEqual(["demo"]);
    expect(f.engine.guards.has("demo:ready")).toBe(false);
    expect(f.engine.commands.get("demo.mark-ready")).toBeNull();
    expect(existsSync(join(skillsRoot(f.home), "demo"))).toBe(false);
  });

  it("keeps a shipped plugin's approval through an fctry update, not through an edit", async () => {
    const install = join(f.root, "install");
    const shipped = join(install, "plugins");
    cpSync(CORE_PLUGIN_DIR, join(shipped, "core"), { recursive: true });
    const seen = join(f.root, "seen.txt");
    /** An fctry release: the package version and the shipped plugin's files change together. */
    const release = (version: string) => {
      writePlugin(install, { "package.json": { name: "fctry", version } });
      writePlugin(join(shipped, "bundled"), {
        "fctry-plugin.json": manifest("bundled", {
          version,
          hooks: [{ on: "task.created", run: `printf ${version} > '${seen}'` }],
        }),
      });
    };
    const start = () =>
      createEngine({
        home: join(f.root, "home-shipped"),
        corePluginDir: join(shipped, "core"),
        modules: [tasksModule, pluginsModule],
      });
    const call = async <T>(engine: Engine, name: string, input: unknown): Promise<T> => {
      const result = (await engine.invoke(name, input, "ui")) as T;
      await settled(engine);
      return result;
    };

    release("0.1.0");
    const first = await start();
    try {
      await call(first, "plugin.approve", { id: "bundled" });
    } finally {
      await first.close();
    }
    // An update of fctry replaces the shipped files while the daemon is down.
    release("0.2.0");
    const engine = await start();
    try {
      const listed = await call<PluginSummary[]>(engine, "plugin.list", {});
      expect(listed.find((plugin) => plugin.id === "bundled")).toMatchObject({
        approved: true,
        enabled: true,
        state: "enabled",
        version: "0.2.0",
        approvalReason: null,
      });

      // An update while the daemon runs: the next event reaches the new hook.
      await call(engine, "project.add", { path: f.repo });
      release("0.3.0");
      await call(engine, "task.create", { project: "demo", kind: "build", title: "Hi" });
      await hostOf(engine).settled();
      expect(readFileSync(seen, "utf8")).toBe("0.3.0");
      expect(engine.store.plugins.get("bundled")).toMatchObject({
        approved: true,
        state: "enabled",
        version: "0.3.0",
      });

      // An edit without an update withdraws the approval like for any other plugin.
      writePlugin(join(shipped, "bundled"), { "lib.mjs": "export {};\n" });
      expect(await call<PluginDetail>(engine, "plugin.get", { id: "bundled" })).toMatchObject({
        approved: false,
        state: "needs_approval",
        approvalReason: "Changed since approval: lib.mjs (new).",
      });
    } finally {
      await engine.close();
    }
  });

  it("moves shipped plugins to another fctry installation and keeps a removed one out", async () => {
    const home = join(f.root, "home-moved");
    /** fctry installed for one Node version (fnm), with the shipped plugins `bundled` and `dropped`. */
    const install = (nodeDir: string, version: string): string => {
      const pkg = join(f.root, nodeDir, "lib", "node_modules", "fctry");
      cpSync(CORE_PLUGIN_DIR, join(pkg, "plugins", "core"), { recursive: true });
      writePlugin(pkg, { "package.json": { name: "fctry", version } });
      for (const id of ["bundled", "dropped"]) {
        writePlugin(join(pkg, "plugins", id), {
          "fctry-plugin.json": manifest(id, {
            version,
            hooks: [{ on: "task.created", run: "true" }],
          }),
        });
      }
      return join(pkg, "plugins", "core");
    };
    const start = (corePluginDir: string) =>
      createEngine({ home, corePluginDir, modules: [tasksModule, pluginsModule] });

    const before = await start(install("v24.14.1", "0.1.0"));
    try {
      await before.invoke("plugin.approve", { id: "bundled" }, "ui");
      await before.invoke("plugin.remove", { id: "dropped" }, "ui");
      await settled(before);
    } finally {
      await before.close();
    }

    // The old installation stays on disk, as fnm keeps every Node version.
    const core = install("v24.15.0", "0.2.0");
    const after = await start(core);
    try {
      expect(after.store.plugins.get("bundled")).toMatchObject({
        path: join(dirname(core), "bundled"),
        approved: true,
        enabled: true,
        state: "enabled",
        version: "0.2.0",
      });
      expect(after.store.plugins.get("dropped")).toBeNull();
    } finally {
      await after.close();
    }
  });

  it("reports every problem of a broken plugin", async () => {
    const dir = writePlugin(join(f.root, "broken"), {
      "fctry-plugin.json": manifest("other", {
        processes: ["processes/p.json", "processes/gone.json"],
      }),
      "skills/one/SKILL.md": "---\nname: two\n---\nbody\n",
      "processes/p.json": {
        ...localProcess,
        idPrefix: "B",
        stages: [
          { id: "inbox", title: "Inbox", card: "nope", skill: "core/missing", driver: "human" },
          { id: "done", title: "Done", card: "done", skill: null, terminal: true },
        ],
        transitions: [{ from: "inbox", to: "done", guards: ["x:unknown"] }],
      },
    });
    const result = await f.call<PluginValidation>("plugin.validate", { path: dir });
    expect(result.ok).toBe(false);
    expect(result.problems).toEqual(
      expect.arrayContaining([
        { path: "fctry-plugin.json", message: "id: other must equal the directory name broken" },
        { path: "processes/gone.json", message: "does not exist" },
        { path: "skills/one/SKILL.md", message: "name: two must equal the directory name one" },
        { path: "skills/one/SKILL.md", message: "needs a description in its frontmatter" },
        { path: "processes/p.json#stages.0", message: "card: unknown card nope" },
        { path: "processes/p.json#stages.0", message: "skill: unknown skill core/missing" },
        { path: "processes/p.json#transitions.0", message: "guards: unknown guard x:unknown" },
        { path: "processes/p.json", message: "idPrefix: B is already used by core/build" },
      ]),
    );
  });

  it("puts a plugin whose server module throws in state error and keeps answering", async () => {
    const dir = writePlugin(join(f.root, "crash"), {
      "fctry-plugin.json": manifest("crash", { server: "server.mjs" }),
      "server.mjs": 'export default function () { throw new Error("cannot start"); }\n',
    });
    await f.call("plugin.add", { path: dir });
    const result = await f.call<PluginSummary>("plugin.approve", { id: "crash" });
    expect(result).toMatchObject({ state: "error", error: "cannot start" });
    expect(f.engine.store.events.list({ types: ["plugin.error"] }).at(-1)?.data).toEqual({
      pluginId: "crash",
      message: "cannot start",
    });
    expect(await f.call("project.list", {})).toEqual([]);
  });
});

describe("patches and guards", () => {
  it("blocks the patched transition with the plugin guard, fails closed on a throw, then allows it", async () => {
    const dir = writePlugin(join(f.root, "gatekeeper"), {
      "fctry-plugin.json": manifest("gatekeeper", {
        server: "server.mjs",
        patches: [
          {
            process: "core/build",
            insertStages: [
              {
                after: "ready",
                stage: { id: "audit", title: "Audit", card: "ready", skill: null, driver: "human" },
                guards: ["gatekeeper:open"],
              },
            ],
          },
        ],
      }),
      "server.mjs": `export default function register(fctry) {
  fctry.guards.register("open", () => {
    const mode = fctry.kv.get("mode");
    if (mode === "throw") throw new Error("kaboom");
    return mode === "open" ? { ok: true } : { ok: false, reason: "The gate keeper is closed." };
  });
  fctry.commands.register({
    name: "gatekeeper.set",
    description: "Set the mode.",
    input: fctry.z.strictObject({ mode: fctry.z.string() }),
    async handler(input) {
      fctry.kv.set("mode", input.mode);
      const projects = await fctry.call("project.list", {});
      return { mode: input.mode, projects: projects.length };
    },
  });
}
`,
    });
    await f.call("project.add", { path: f.repo });
    await f.call("plugin.add", { path: dir });
    expect(await f.call<PluginSummary>("plugin.approve", { id: "gatekeeper" })).toMatchObject({
      state: "enabled",
    });
    const task = await f.call<Task>("task.create", {
      project: "demo",
      kind: "build",
      title: "Demo",
      spec: SPEC,
    });
    await f.call("spec.freeze", { id: task.id });
    await f.call("task.advance", { id: task.id });
    expect(f.engine.store.tasks.get(task.id)?.stage).toBe("audit");

    const closed = await refusal(f.call("task.advance", { id: task.id, to: "building" }));
    expect(closed.code).toBe("guard_failed");
    expect(closed.reasons).toEqual(["The gate keeper is closed."]);

    expect(await f.call("gatekeeper.set", { mode: "throw" }, "agent")).toEqual({
      mode: "throw",
      projects: 1,
    });
    const thrown = await refusal(f.call("task.advance", { id: task.id, to: "building" }));
    expect(thrown.reasons).toEqual(["Guard gatekeeper:open failed: kaboom"]);
    expect(await f.call<unknown[]>("project.list", {})).toHaveLength(1);

    await f.call("gatekeeper.set", { mode: "open" });
    await f.call("task.advance", { id: task.id, to: "building" });
    expect(f.engine.store.tasks.get(task.id)?.stage).toBe("building");

    await f.call("plugin.disable", { id: "gatekeeper" });
    const process = f.engine.processes.effective("demo", "core/build");
    expect(process.stages.map((stage) => stage.id)).not.toContain("audit");
  });
});

describe("project plugins", () => {
  it("applies a project plugin's process to its project only and discovers new ones on reload", async () => {
    writePlugin(join(f.repo, ".fctry", "plugins", "local"), {
      "fctry-plugin.json": manifest("local", { processes: ["processes/local.json"] }),
      "processes/local.json": localProcess,
    });
    await f.call("project.add", { path: f.repo });
    await f.call("project.add", { path: newRepo("other") });
    const listed = await f.call<PluginSummary[]>("plugin.list", {});
    expect(listed.find((plugin) => plugin.id === "local")).toMatchObject({
      scope: "project",
      projectId: "demo",
      state: "disabled",
    });

    // Without server, ui, hooks or patches an agent may enable it.
    expect(await f.call<PluginSummary>("plugin.enable", { id: "local" }, "agent")).toMatchObject({
      state: "enabled",
    });
    expect(f.engine.processes.list("demo").map((info) => info.ref)).toContain("local/local");
    expect(f.engine.processes.list("other").map((info) => info.ref)).not.toContain("local/local");
    expect(() => f.engine.processes.effective("other", "local/local")).toThrow(/not found/);

    writePlugin(join(f.repo, ".fctry", "plugins", "late"), {
      "fctry-plugin.json": manifest("late"),
    });
    const reloaded = await f.call<PluginSummary[]>("plugin.reload", {});
    expect(reloaded.find((plugin) => plugin.id === "late")).toMatchObject({
      scope: "project",
      projectId: "demo",
    });
    expect(reloaded.find((plugin) => plugin.id === "local")?.state).toBe("enabled");

    const removedCore = await refusal(f.call("plugin.remove", { id: "core" }));
    expect(removedCore.code).toBe("conflict");
    await f.call("plugin.remove", { id: "local" });
    expect(f.engine.processes.list("demo").map((info) => info.ref)).not.toContain("local/local");
  });
});

describe("actions", () => {
  const acts = () =>
    writePlugin(join(f.root, "acts"), {
      "fctry-plugin.json": manifest("acts", {
        actions: [
          {
            id: "echo-branch",
            title: "Echo branch",
            appliesTo: { process: "core/build" },
            run: "echo {task.branch}",
            via: "daemon",
          },
          {
            id: "write-title",
            title: "Write title",
            appliesTo: { process: "core/build", stages: ["ready"] },
            run: "printf '%s' {task.title} > title.txt",
            via: "daemon",
          },
          {
            id: "fail",
            title: "Fail",
            appliesTo: { process: "core/build" },
            run: "echo nope; exit 3",
            via: "daemon",
          },
          {
            id: "merge",
            title: "Merge",
            appliesTo: { process: "core/build" },
            run: "echo merging {pr.number}",
            via: "daemon",
            onSuccess: { prState: "merged" },
          },
        ],
      }),
    });

  it("refuses an unresolved placeholder, keeps titles literal, records the result and reports the PR", async () => {
    await f.call("project.add", { path: f.repo });
    await f.call("plugin.add", { path: acts() });
    await f.call("plugin.approve", { id: "acts" });
    const title = "it's $(touch pwned) `touch pwned2` $HOME";
    const task = await f.call<Task>("task.create", { project: "demo", kind: "build", title });

    const unresolved = await refusal(
      f.call("plugin.action", { plugin: "acts", action: "echo-branch", task: task.id }),
    );
    expect(unresolved.code).toBe("invalid_input");
    expect(unresolved.message).toBe("run: unresolved placeholder {task.branch}");

    expect(
      (
        await refusal(
          f.engine.invoke(
            "plugin.action",
            { plugin: "acts", action: "write-title", task: task.id },
            "agent",
          ),
        )
      ).code,
    ).toBe("forbidden_actor");

    const written = await f.call("plugin.action", {
      plugin: "acts",
      action: "write-title",
      task: task.id,
    });
    expect(written).toMatchObject({ exitCode: 0, via: "daemon", message: null });
    expect(readFileSync(join(f.repo, "title.txt"), "utf8")).toBe(title);
    expect(existsSync(join(f.repo, "pwned"))).toBe(false);
    expect(existsSync(join(f.repo, "pwned2"))).toBe(false);

    const failed = await f.call("plugin.action", { plugin: "acts", action: "fail", task: task.id });
    expect(failed).toMatchObject({
      exitCode: 3,
      lines: ["nope"],
      message: "The command failed with exit code 3.",
    });
    const notes = f.engine.store.events
      .listByTask(task.id)
      .flatMap((event) => (isEventType(event, "task.note") ? [event.data.text] : []));
    expect(notes.at(-1)).toBe("Fail (acts/fail) finished with exit code 3.\nnope");

    await f.call("pr.set", {
      id: task.id,
      number: 41,
      url: "https://example.com/pr/41",
      state: "open",
    });
    expect(
      await f.call("plugin.action", { plugin: "acts", action: "merge", task: task.id }),
    ).toMatchObject({ exitCode: 0, lines: ["merging 41"] });
    expect(f.engine.store.tasks.get(task.id)?.pr?.state).toBe("merged");
  });
});

describe("hooks", () => {
  it("runs a hook with the event on stdin and records its failure", async () => {
    const dir = writePlugin(join(f.root, "hooky"), {
      "fctry-plugin.json": manifest("hooky", {
        hooks: [
          {
            on: "task.created",
            run: 'cat > seen.json; printf %s "$FCTRY_URL" > url.txt; echo broken >&2; exit 3',
          },
        ],
      }),
    });
    await f.call("project.add", { path: f.repo });
    await f.call("plugin.add", { path: dir });
    await f.call("plugin.approve", { id: "hooky" });
    const task = await f.call<Task>("task.create", { project: "demo", kind: "build", title: "Hi" });
    expect(f.engine.store.tasks.get(task.id)).not.toBeNull();
    await hostOf(f.engine).settled();

    const seen = JSON.parse(readFileSync(join(dir, "seen.json"), "utf8")) as {
      type: string;
      taskId: string;
    };
    expect(seen).toMatchObject({ type: "task.created", taskId: task.id });
    expect(readFileSync(join(dir, "url.txt"), "utf8")).toBe("http://127.0.0.1:4780");
    const errors = f.engine.store.errors.list().filter((row) => row.source === "plugin:hooky");
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toMatch(/exited 3: broken$/);
    expect(errors[0]?.taskId).toBe(task.id);
  });
});

describe("review fixes", () => {
  it("never delivers plugin-caused errors to plugins, so two failing listeners do not loop", async () => {
    for (const id of ["loud-a", "loud-b"]) {
      const dir = writePlugin(join(f.root, id), {
        "fctry-plugin.json": manifest(id, { server: "server.mjs" }),
        "server.mjs": `export default function (fctry) {
  fctry.on("*", (event) => {
    fctry.kv.set(\`seen:\${String(event.id)}\`, event.type);
    throw new Error("${id} fails");
  });
}
`,
      });
      await f.call("plugin.add", { path: dir });
      await f.call("plugin.approve", { id });
    }
    await f.call("project.add", { path: f.repo });
    await hostOf(f.engine).settled();
    for (const id of ["loud-a", "loud-b"]) {
      const seen = f.engine.store.pluginKv
        .list(id, "seen:")
        .map((key) => f.engine.store.pluginKv.get(id, key));
      expect(seen).toContain("project.added");
      expect(seen).not.toContain("error.reported");
      expect(
        f.engine.store.errors.list().filter((row) => row.source === `plugin:${id}`).length,
      ).toBeGreaterThan(0);
    }
  });

  it("keeps a removed plugin out of discovery until plugin.add registers it again", async () => {
    const { path } = await f.call<{ path: string }>("plugin.scaffold", { id: "gone" });
    await f.call("plugin.remove", { id: "gone" });
    const ids = (list: PluginSummary[]) => list.map((plugin) => plugin.id);
    expect(ids(await f.call<PluginSummary[]>("plugin.reload", {}))).not.toContain("gone");
    expect(existsSync(join(path, "fctry-plugin.json"))).toBe(true);
    await f.call("plugin.add", { path });
    await f.call("plugin.reload", {});
    expect(ids(await f.call<PluginSummary[]>("plugin.list", {}))).toContain("gone");
  });

  it("protects existing plugin state on startup without following links", async () => {
    const home = join(f.root, "old-home");
    const dir = join(home, "plugin-state");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "disabled.json");
    const other = join(f.root, "other.json");
    writeFileSync(file, "{}");
    writeFileSync(other, "{}");
    chmodSync(dir, 0o755);
    chmodSync(file, 0o644);
    chmodSync(other, 0o644);
    symlinkSync(other, join(dir, "link.json"));
    const engine = await createEngine({
      home,
      corePluginDir: CORE_PLUGIN_DIR,
      modules: [pluginsModule],
    });
    try {
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(other).mode & 0o777).toBe(0o644);
    } finally {
      await engine.close();
    }
  });

  it.each(["enabled", "disabled"])("removes only the %s shipped Sessions index", async (state) => {
    const id = "sessions";
    await f.call("plugin.configure", { id, values: { intervalMinutes: 0 } });
    expect(await f.call("plugin.approve", { id })).toMatchObject({ state: "enabled" });
    const dir = join(f.home, id);
    const index = join(dir, "index.db");
    const notes = join(dir, "index.db.backup");
    writeFileSync(notes, "keep");
    if (state === "disabled") {
      await f.call("plugin.disable", { id });
      for (const suffix of ["-wal", "-shm", "-journal"]) writeFileSync(index + suffix, "old");
      await f.call("plugin.reload", { id });
      expect(existsSync(index + "-wal")).toBe(true);
    }
    expect(existsSync(index)).toBe(true);
    await f.call("plugin.remove", { id });
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      expect(existsSync(index + suffix)).toBe(false);
    }
    expect(readFileSync(notes, "utf8")).toBe("keep");
  });

  it("does not follow a linked Sessions directory or clean up for an unrelated plugin of the same id", async () => {
    const id = "sessions";
    const dir = join(f.home, id);
    const outside = join(f.root, "elsewhere");
    mkdirSync(outside);
    writeFileSync(join(outside, "index.db"), "keep");
    symlinkSync(outside, dir);
    await f.call("plugin.remove", { id });
    expect(readFileSync(join(outside, "index.db"), "utf8")).toBe("keep");

    const path = writePlugin(join(f.root, "other-plugin"), {
      "fctry-plugin.json": manifest(id),
    });
    await f.call("plugin.add", { path });
    await f.call("plugin.remove", { id });
    expect(readFileSync(join(outside, "index.db"), "utf8")).toBe("keep");
  });

  it("runs a plugin's onUnload functions when it is disabled", async () => {
    const dir = writePlugin(join(f.root, "ticker"), {
      "fctry-plugin.json": manifest("ticker", { server: "server.mjs" }),
      "server.mjs": `export default function (fctry) {
  fctry.onUnload(() => {
    fctry.kv.set("stopped", true);
  });
}
`,
    });
    await f.call("plugin.add", { path: dir });
    await f.call("plugin.approve", { id: "ticker" });
    expect(f.engine.store.pluginKv.get("ticker", "stopped")).toBeUndefined();
    await f.call("plugin.disable", { id: "ticker" });
    expect(f.engine.store.pluginKv.get("ticker", "stopped")).toBe(true);
  });

  it("does not extend a disposer's storage access past its first await", async () => {
    const id = "delayed";
    const path = writePlugin(join(f.root, id), {
      "fctry-plugin.json": manifest(id, { server: "server.mjs" }),
      "server.mjs": `export default function (fctry) {
  fctry.onUnload(async () => {
    await Promise.resolve();
    fctry.secrets.set("late", "secret");
  });
}
`,
    });
    await f.call("plugin.add", { path });
    await f.call("plugin.approve", { id });
    await f.call("plugin.remove", { id });
    expect(existsSync(join(f.home, "secrets", "delayed.json"))).toBe(false);
    expect(f.engine.store.errors.list()).toContainEqual(
      expect.objectContaining({ source: "plugin:delayed", message: "Plugin delayed was unloaded" }),
    );
  });

  it("bounds a server module that never finishes loading", async () => {
    hostOf(f.engine).serverLoadTimeoutMs = 100;
    const dir = writePlugin(join(f.root, "stuck"), {
      "fctry-plugin.json": manifest("stuck", { server: "server.mjs" }),
      "server.mjs": "export default function () { return new Promise(() => {}); }\n",
    });
    await f.call("plugin.add", { path: dir });
    expect(await f.call<PluginSummary>("plugin.approve", { id: "stuck" })).toMatchObject({
      state: "error",
      error: "server.mjs did not finish loading within 0.1 s",
    });
    expect((await f.call<PluginSummary[]>("plugin.list", {})).length).toBeGreaterThan(1);
  });
});

describe("entry skills", () => {
  it("needs the skill named like the plugin and mirrors enabled entry skills for the CLI", async () => {
    const index = () => readFileSync(join(f.home, "run", "entry-skills.json"), "utf8");
    expect(index()).toBe("[]\n");
    const dir = writePlugin(join(f.root, "handbook"), {
      "fctry-plugin.json": manifest("handbook", { entrySkill: true }),
    });
    expect(await f.call<PluginValidation>("plugin.validate", { path: dir })).toEqual({
      ok: false,
      problems: [
        {
          path: "skills/handbook/SKILL.md",
          message: "does not exist; entrySkill needs the skill named like the plugin",
        },
      ],
    });
    writePlugin(dir, {
      "skills/handbook/SKILL.md":
        "---\nname: handbook\ndescription: Read the handbook\n---\n\n# Handbook\n",
    });
    expect(await f.call<PluginValidation>("plugin.validate", { path: dir })).toEqual({
      ok: true,
      problems: [],
    });

    await f.call("plugin.add", { path: dir });
    expect(index()).toBe("[]\n");
    await f.call("plugin.enable", { id: "handbook" }, "agent");
    expect(index()).toBe('["handbook"]\n');
    await f.call("plugin.disable", { id: "handbook" });
    expect(index()).toBe("[]\n");
  });
});

describe("home, error and brief notes", () => {
  const noter = (id: string, note: string) =>
    writePlugin(join(f.root, id), {
      "fctry-plugin.json": manifest(id, { server: "server.mjs" }),
      "server.mjs": `export default function (fctry) {
  fctry.commands.register({
    name: "${id}.claim",
    description: "Always refused.",
    input: fctry.z.strictObject({}),
    handler() {
      throw fctry.error("conflict", "taken");
    },
  });
  fctry.brief.register((ctx) => ${note});
}
`,
    });

  it("answers a plugin refusal by its code and puts plugin notes into the brief", async () => {
    await f.call("project.add", { path: f.repo });
    await f.call("plugin.add", {
      path: noter("noter", "`home ${fctry.home} role ${ctx.role} task ${ctx.task.id}`"),
    });
    await f.call("plugin.approve", { id: "noter" });

    const refused = await refusal(f.call("noter.claim", {}, "agent"));
    expect(refused.code).toBe("conflict");
    expect(refused.message).toBe("taken");
    expect(f.engine.store.errors.list()).toEqual([]);

    const first = await f.call<Task>("task.create", {
      project: "demo",
      kind: "build",
      title: "First",
      spec: SPEC,
    });
    const brief = await f.call<Brief>("task.start", { id: first.id }, "agent");
    expect(brief.notes).toEqual([
      { plugin: "noter", text: `home ${f.home} role worker task ${first.id}` },
    ]);

    // A second plugin whose note throws leaves the first note in place and is recorded.
    await f.call("plugin.add", {
      path: noter("thrower", '(() => { throw new Error("no note"); })()'),
    });
    await f.call("plugin.approve", { id: "thrower" });
    const handover = { summary: "Half done", done: [], next: [], openQuestions: [], files: [] };
    await f.call("task.pause", { id: first.id, handover }, "agent");
    const continued = await f.call<Brief>("task.continue", { id: first.id }, "agent");
    expect(continued.notes).toEqual(brief.notes);
    const errors = f.engine.store.errors.list();
    expect(errors.map((row) => [row.source, row.message, row.taskId])).toEqual([
      ["plugin:thrower", "no note", first.id],
    ]);

    await f.call("plugin.disable", { id: "noter" });
    await f.call("plugin.disable", { id: "thrower" });
    const second = await f.call<Task>("task.create", {
      project: "demo",
      kind: "build",
      title: "Second",
      spec: SPEC,
    });
    expect((await f.call<Brief>("task.start", { id: second.id }, "agent")).notes).toEqual([]);
  });
});
