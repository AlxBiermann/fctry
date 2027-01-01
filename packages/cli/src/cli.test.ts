import { execFile, spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer as createNetServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ENTRY_SKILLS, HUMAN_STEP_REASON } from "@fctry/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AGENT_MARKERS } from "./actor.ts";
import { VERSION } from "./paths.ts";
import { main } from "./program.ts";

interface Call {
  name: string;
  actor: string | undefined;
  /** `x-fctry-event-depth`, sent only from a plugin hook. */
  depth?: string | undefined;
  body: unknown;
}
interface Reply {
  status: number;
  body: unknown;
}

const BIN = fileURLToPath(new URL("./bin.ts", import.meta.url));

let server: Server;
let url: string;
let port: number;
let calls: Call[];
let replies: Map<string, Reply>;
let home: string;
let userHome: string;
let cwd: string;
/** The home the test daemon reports in its health; undefined plays a daemon from before it did. */
let reportedHome: string | undefined;

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

beforeEach(async () => {
  calls = [];
  replies = new Map();
  server = createServer((request, response) => {
    void (async () => {
      const path = request.url ?? "";
      if (request.method === "GET" && path === "/api/health") {
        send(response, 200, {
          ok: true,
          version: "0.1.0",
          pid: process.pid,
          ...(reportedHome === undefined ? {} : { home: reportedHome }),
        });
        return;
      }
      const name = path.replace("/api/rpc/", "");
      const header = request.headers["x-fctry-actor"];
      const depth = request.headers["x-fctry-event-depth"];
      calls.push({
        name,
        actor: typeof header === "string" ? header : undefined,
        ...(typeof depth === "string" ? { depth } : {}),
        body: JSON.parse(await readBody(request)) as unknown,
      });
      const reply = replies.get(name) ?? { status: 200, body: { ok: true, result: {} } };
      send(response, reply.status, reply.body);
    })();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
  url = `http://127.0.0.1:${String(port)}`;
  const root = await mkdtemp(join(tmpdir(), "fctry-cli-"));
  home = join(root, "fctry-home");
  userHome = join(root, "user");
  cwd = join(root, "work");
  await mkdir(join(home, "run"), { recursive: true });
  await mkdir(userHome, { recursive: true });
  await mkdir(cwd, { recursive: true });
  await writeDaemonInfo(port);
  reportedHome = home;
});

afterEach(async () => {
  await new Promise<void>((done) =>
    server.close(() => {
      done();
    }),
  );
  await rm(join(home, ".."), { recursive: true, force: true });
});

async function writeDaemonInfo(daemonPort: number): Promise<void> {
  await writeFile(
    join(home, "run/daemon.json"),
    JSON.stringify({
      pid: process.pid,
      port: daemonPort,
      url: `http://127.0.0.1:${String(daemonPort)}`,
      version: "0.1.0",
      startedAt: "2026-12-09T10:00:00.000Z",
    }),
  );
}

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function run(
  argv: string[],
  options: {
    tty?: boolean;
    /** A person runs it: standard input is a terminal. */
    person?: boolean;
    env?: Record<string, string>;
    stdin?: string;
  } = {},
): Promise<RunResult> {
  let stdout = "";
  let stderr = "";
  const code = await main(argv, {
    env: { HOME: userHome, FCTRY_HOME: home, PATH: process.env.PATH, ...options.env },
    cwd,
    stdin: Object.assign(Readable.from([options.stdin ?? ""]), { isTTY: options.person === true }),
    stdout: {
      isTTY: options.tty ?? false,
      write: (text: string) => (stdout += text),
    },
    stderr: { write: (text: string) => (stderr += text) },
  });
  return { code, stdout, stderr };
}

/** A port nothing listens on. */
async function closedPort(): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>((done) => probe.listen(0, "127.0.0.1", done));
  const free = (probe.address() as AddressInfo).port;
  await new Promise<void>((done) =>
    probe.close(() => {
      done();
    }),
  );
  return free;
}

describe("generated registry commands", () => {
  it("requires a gate scope without a terminal and accepts an explicit choice", async () => {
    const config = { schema: 1, checks: [{ id: "lint", run: "make lint" }] };
    const args = ["gate", "init", "demo", "--config", JSON.stringify(config)];
    expect((await run(args)).code).toBe(2);
    expect(calls).toEqual([]);
    const result = await run([...args, "--scope", "user"], { person: true });
    expect(result.code).toBe(0);
    expect(calls[0]).toMatchObject({
      name: "gate.init",
      actor: "cli",
      body: { project: "demo", scope: "user", config },
    });
  });

  it("keeps agent messages as one argument and targets the selected run for approvals", async () => {
    const message = 'Keep "two words" and $HOME as written';
    await run(["agent", "prompt", "B-14", message], { person: true });
    await run(["agent", "respond", "B-14", "request-1", "reject", "--run-id", "old"], {
      person: true,
    });
    expect(calls).toEqual([
      { name: "agent.prompt", actor: "cli", body: { id: "B-14", message } },
      {
        name: "agent.respond",
        actor: "cli",
        body: { id: "B-14", requestId: "request-1", optionId: "reject", runId: "old" },
      },
    ]);
  });
  it("keeps local and plugin-qualified launchers as ordinary CLI strings", async () => {
    for (const launcher of ["start", "core/continue", "lab/check"]) {
      await run(["agent", "start", "B-14", "--launcher", launcher], { person: true });
    }
    expect(calls.map((call) => call.body)).toEqual([
      { id: "B-14", launcher: "start" },
      { id: "B-14", launcher: "core/continue" },
      { id: "B-14", launcher: "lab/check" },
    ]);
    expect(
      (await run(["agent", "start", "B-14", "--launcher", "lab/../check"], { person: true })).code,
    ).toBe(2);
    expect(calls).toHaveLength(3);
  });

  it("maps positional arguments, kebab options, JSON objects and local paths", async () => {
    const result = await run(
      [
        "task",
        "start",
        "B-14",
        "--role",
        "reviewer",
        "--agent",
        '{"label":"claude","harness":"claude"}',
        "--cwd",
        "sub/dir",
      ],
      { person: true },
    );
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(calls).toEqual([
      {
        name: "task.start",
        actor: "cli",
        body: {
          id: "B-14",
          role: "reviewer",
          agent: { label: "claude", harness: "claude" },
          cwd: resolve(cwd, "sub/dir"),
        },
      },
    ]);
  });

  it("sends a plugin hook's event depth along, so its calls stay in the hook's chain", async () => {
    await run(["task", "note", "B-2", "--text", "seen"], { env: { FCTRY_EVENT_DEPTH: "2" } });
    await run(["task", "note", "B-2", "--text", "seen"]);
    // Anything but a whole number is no depth, and is not sent.
    await run(["task", "note", "B-2", "--text", "seen"], { env: { FCTRY_EVENT_DEPTH: "" } });
    await run(["task", "note", "B-2", "--text", "seen"], { env: { FCTRY_EVENT_DEPTH: "abc" } });
    expect(calls.map((call) => call.depth)).toEqual(["2", undefined, undefined, undefined]);
  });

  it("collects repeatable array options and converts numbers and boolean flags", async () => {
    await run(["plugin", "scaffold", "demo", "--with", "server", "--with", "ui"]);
    await run([
      "pr",
      "set",
      "B-2",
      "--number",
      "413",
      "--url",
      "https://x/pr/413",
      "--state",
      "open",
      "--comments",
      "2",
    ]);
    await run(["gate", "get", "B-2", "--wait"]);
    expect(calls.map((call) => call.body)).toEqual([
      { id: "demo", with: ["server", "ui"] },
      { id: "B-2", number: 413, url: "https://x/pr/413", state: "open", comments: 2 },
      { id: "B-2", wait: true },
    ]);
  });

  it("merges --json from a file with options that override its keys", async () => {
    const findings = [{ severity: "major", file: "src/a.ts", line: 3, summary: "Retries forever" }];
    await writeFile(
      join(cwd, "review.json"),
      JSON.stringify({ sessionId: "S-old", verdict: "approve", findings }),
    );
    const result = await run([
      "review",
      "submit",
      "B-3",
      "--session-id",
      "S-7",
      "--verdict",
      "changes-requested",
      "--json",
      "@review.json",
    ]);
    expect(result.code).toBe(0);
    expect(calls[0]?.body).toEqual({
      id: "B-3",
      sessionId: "S-7",
      verdict: "changes-requested",
      findings,
    });
  });

  it("reads --json from stdin and array items from @files", async () => {
    await writeFile(join(cwd, "item.json"), '{"source":"github","body":"Rename the flag"}');
    await run(["feedback", "add", "--json", "-", "--items", "@item.json"], {
      stdin: '{"id":"B-4"}',
    });
    expect(calls[0]?.body).toEqual({
      id: "B-4",
      items: [{ source: "github", body: "Rename the flag" }],
    });
  });

  it("reads @file values as text and prints with the definition's text formatter", async () => {
    const spec = "## Goal\n\nShip it.\n";
    await writeFile(join(cwd, "spec.md"), spec);
    replies.set("task.create", {
      status: 200,
      body: { ok: true, result: { id: "B-1", existed: false } },
    });
    const result = await run(
      [
        "task",
        "create",
        "--project",
        "demo",
        "--kind",
        "build",
        "--title",
        "Demo",
        "--spec",
        "@spec.md",
      ],
      { tty: true },
    );
    expect(result).toEqual({ code: 0, stdout: "B-1\n", stderr: "" });
    expect(calls[0]?.body).toEqual({ project: "demo", kind: "build", title: "Demo", spec });
  });

  it("reports a continued gate without formatting a nonexistent agent", async () => {
    replies.set("agent.resume", { status: 200, body: { ok: true, result: null } });
    const result = await run(["agent", "resume", "B-14", "--paused-stage", "validating"], {
      person: true,
      tty: true,
    });
    expect(calls[0]?.body).toEqual({ id: "B-14", pausedStage: "validating" });
    expect(result).toEqual({
      code: 0,
      stdout: "Task continued without an agent.\n",
      stderr: "",
    });
  });

  it("prints JSON when stdout is not a terminal and a table for arrays in text mode", async () => {
    const rows = [
      { id: "aletha", name: "Aletha", taskCounts: { active: 1 } },
      { id: "fctry", name: "fctry factory", taskCounts: { active: 0 } },
    ];
    replies.set("project.list", { status: 200, body: { ok: true, result: rows } });
    const json = await run(["project", "list"]);
    expect(JSON.parse(json.stdout)).toEqual(rows);
    const text = await run(["project", "list", "--output", "text"]);
    expect(text.stdout).toBe("id      name\naletha  Aletha\nfctry   fctry factory\n");
  });

  it("exits 1 with the error code, message and reasons on stderr", async () => {
    replies.set("task.advance", {
      status: 409,
      body: {
        ok: false,
        error: {
          code: "guard_failed",
          message: "No transition from building passes its guards",
          reasons: ["task has no worktree"],
        },
      },
    });
    const result = await run(["task", "advance", "B-5"]);
    expect(result).toEqual({
      code: 1,
      stdout: "",
      stderr: "guard_failed: No transition from building passes its guards\ntask has no worktree\n",
    });
  });

  it("exits 2 with invalid_input before calling the daemon when the input does not parse", async () => {
    const result = await run(["task", "create", "--project", "demo", "--title", "Demo"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toBe("invalid_input: kind: give process or kind\n");
    const missing = await run(["task", "get"]);
    expect(missing.code).toBe(2);
    expect(missing.stderr).toBe("error: missing required argument 'id'\n");
    const malformed = await run(["task", "get", "b14"]);
    expect(malformed.code).toBe(2);
    expect(malformed.stderr).toMatch(/^error: argument 'id': /);
    expect(calls).toEqual([]);
  });

  it("exits 2 when the daemon refuses the input as invalid_input", async () => {
    replies.set("task.list", {
      status: 400,
      body: {
        ok: false,
        error: { code: "invalid_input", message: "status: must be one of active" },
      },
    });
    expect(await run(["task", "list"])).toEqual({
      code: 2,
      stdout: "",
      stderr: "invalid_input: status: must be one of active\n",
    });
  });

  it.each([
    [["task", "teleport", "B-1"]],
    [["proof", "attach", "B-1", "--kind", "gif", "--path", "a.gif"]],
    [["plugin", "scaffold", "demo", "--with", "server", "--with", "nope"]],
    [["task", "start", "B-1", "--colour", "red"]],
    [["task", "start", "B-1", "--agent", "{not json"]],
    [["pr", "set", "B-1", "--number", "many"]],
    [["task", "get", "B-1", "--json", "[1]"]],
    [["task", "get", "B-1", "--output", "yaml"]],
  ])("exits 2 on a usage error: %j", async (argv) => {
    const result = await run(argv);
    expect(result.code).toBe(2);
    expect(result.stderr).not.toBe("");
    expect(calls).toEqual([]);
  });

  it("exits 3 when the daemon is unreachable and autostart is off", async () => {
    await rm(join(home, "run/daemon.json"));
    await writeFile(join(home, "config.json"), JSON.stringify({ port: await closedPort() }));
    const result = await run(["task", "get", "B-1"], { env: { FCTRY_NO_AUTOSTART: "1" } });
    expect(result).toEqual({
      code: 3,
      stdout: "",
      stderr: 'The fctry daemon is not running. Start it with "fctry up".\n',
    });
  });

  it("sets the process exit code from bin.ts", async () => {
    await rm(join(home, "run/daemon.json"));
    await writeFile(join(home, "config.json"), JSON.stringify({ port: await closedPort() }));
    const failure = await promisify(execFile)(process.execPath, [BIN, "status"], {
      env: { ...process.env, FCTRY_HOME: home, HOME: userHome },
    }).catch((error: unknown) => error as { code: number; stderr: string });
    expect(failure).toMatchObject({ code: 3 });
  });
});

describe("daemon lifecycle", () => {
  it.each([
    ["answers with another pid", () => port],
    ["does not answer", closedPort],
  ])(
    "down removes a stale run/daemon.json without signalling when health %s",
    async (_, target) => {
      const bystander = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"]);
      try {
        const stalePort = await target();
        await writeFile(
          join(home, "run/daemon.json"),
          JSON.stringify({
            pid: bystander.pid,
            port: stalePort,
            url: `http://127.0.0.1:${String(stalePort)}`,
            version: "0.1.0",
            startedAt: "2026-12-09T10:00:00.000Z",
          }),
        );
        const result = await run(["down"]);
        expect(result).toEqual({
          code: 0,
          stdout: "The fctry daemon is not running.\n",
          stderr: "",
        });
        await expect(readFile(join(home, "run/daemon.json"))).rejects.toThrow();
        expect(bystander.exitCode).toBeNull();
        expect(bystander.signalCode).toBeNull();
      } finally {
        bystander.kill();
      }
    },
  );

  it("up prints the running daemon's URL and saves a given port to config.json", async () => {
    await writeFile(join(home, "config.json"), JSON.stringify({ herdr: { enabled: true } }));
    const result = await run(["up", "--no-open", "--port", "4799"]);
    expect(result).toEqual({ code: 0, stdout: `${url}\n`, stderr: "" });
    expect(JSON.parse(await readFile(join(home, "config.json"), "utf8"))).toEqual({
      herdr: { enabled: true },
      port: 4799,
    });
  });

  it("up refuses a port that is taken by something else", async () => {
    await rm(join(home, "run/daemon.json"));
    const taken = createNetServer((socket) => socket.destroy());
    await new Promise<void>((done) => taken.listen(0, "127.0.0.1", done));
    const takenPort = (taken.address() as AddressInfo).port;
    try {
      const result = await run(["up", "--no-open", "--port", String(takenPort)]);
      expect(result).toEqual({
        code: 1,
        stdout: "",
        stderr: `Port ${String(takenPort)} is in use. Run "fctry up --port <other>".\n`,
      });
    } finally {
      await new Promise<void>((done) =>
        taken.close(() => {
          done();
        }),
      );
    }
  });

  it("status prints the URL, or details as JSON", async () => {
    expect(await run(["status"], { tty: true })).toEqual({
      code: 0,
      stdout: `${url}\n`,
      stderr: "",
    });
    const json = await run(["status", "--output", "json"]);
    expect(JSON.parse(json.stdout)).toEqual({ url, version: "0.1.0", pid: process.pid });
  });

  it("mcp config prints the HTTP URL of the daemon's port and the stdio command", async () => {
    const result = await run(["mcp", "config"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`"url": "${url}/mcp"`);
    expect(result.stdout).toContain('"command": "fctry"');
    expect(result.stdout).toContain('"args": [\n        "mcp"\n      ]');
  });
});

/** A core plugin with the eight entry skills; returns its directory. */
async function writeCorePlugin(): Promise<string> {
  const dir = join(home, "..", "core-plugin");
  for (const name of ENTRY_SKILLS) {
    await mkdir(join(dir, "skills", name), { recursive: true });
    await writeFile(
      join(dir, "skills", name, "SKILL.md"),
      `---\nname: ${name}\ndescription: The ${name} entry point\n---\n\n# ${name}\n\nCall task_${name}.\n`,
    );
  }
  await mkdir(join(dir, "skills/start/references"), { recursive: true });
  await writeFile(join(dir, "skills/start/references/notes.md"), "notes\n");
  return dir;
}

describe("skills install", () => {
  let corePlugin: string;

  beforeEach(async () => {
    corePlugin = await writeCorePlugin();
  });

  async function tree(dir: string): Promise<string[]> {
    const entries = await readdir(dir, { recursive: true, withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile())
      .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
      .sort();
  }

  it("writes the Claude Code plugin with its manifest, entry skills, MCP config and marketplace", async () => {
    const result = await run(["skills", "install", "--harness", "claude"], {
      env: { FCTRY_CORE_PLUGIN: corePlugin },
    });
    expect(result.code).toBe(0);
    const root = join(home, "harness/claude");
    const dir = join(root, "fctry");
    expect(await tree(root)).toEqual(
      [
        ".claude-plugin/marketplace.json",
        "fctry/.claude-plugin/plugin.json",
        "fctry/.mcp.json",
        ...ENTRY_SKILLS.map((name) => `fctry/skills/${name}/SKILL.md`),
        "fctry/skills/start/references/notes.md",
      ].sort(),
    );
    expect(JSON.parse(await readFile(join(dir, ".claude-plugin/plugin.json"), "utf8"))).toEqual({
      name: "fctry",
      version: VERSION,
      description: "Delegate and track work in the local fctry factory",
    });
    expect(JSON.parse(await readFile(join(dir, ".mcp.json"), "utf8"))).toEqual({
      mcpServers: { fctry: { type: "http", url: `${url}/mcp` } },
    });
    expect(await readFile(join(dir, "skills/pause/SKILL.md"), "utf8")).toContain("name: pause\n");
    expect(result.stdout).toContain(`claude --plugin-dir ${dir}\n`);
    expect(result.stdout).toContain(`claude plugin marketplace add ${root}\n`);
  });

  it("writes fctry-<name> skills for agents and prints the MCP snippet", async () => {
    const result = await run(["skills", "install", "--harness", "agents"], {
      env: { FCTRY_CORE_PLUGIN: corePlugin },
    });
    expect(result.code).toBe(0);
    const root = join(userHome, ".agents/skills");
    expect(await tree(root)).toEqual(
      [
        ...ENTRY_SKILLS.map((name) => `fctry-${name}/SKILL.md`),
        "fctry-start/references/notes.md",
      ].sort(),
    );
    expect(await readFile(join(root, "fctry-continue/SKILL.md"), "utf8")).toBe(
      "---\nname: fctry-continue\ndescription: The continue entry point\n---\n\n# continue\n\nCall task_continue.\n",
    );
    expect(result.stdout).toContain(`"url": "${url}/mcp"`);
  });

  it("adds the entry skill of each enabled plugin the engine listed", async () => {
    const skill = join(home, "run/skills/knowledge/knowledge");
    await mkdir(skill, { recursive: true });
    await writeFile(
      join(skill, "SKILL.md"),
      "---\nname: knowledge\ndescription: The knowledge base\n---\n\n# knowledge\n",
    );
    // An id without its skill in the tree is left out.
    await writeFile(join(home, "run/entry-skills.json"), '["gone","knowledge"]\n');

    const claude = await run(["skills", "install", "--harness", "claude"], {
      env: { FCTRY_CORE_PLUGIN: corePlugin },
    });
    expect(claude.code).toBe(0);
    const skills = (await tree(join(home, "harness/claude/fctry/skills"))).filter((file) =>
      file.endsWith("/SKILL.md"),
    );
    expect(skills).toEqual([...ENTRY_SKILLS, "knowledge"].map((name) => `${name}/SKILL.md`).sort());
    expect(claude.stdout).toContain("/fctry:intake, /fctry:retro, /fctry:knowledge.");

    const agents = await run(["skills", "install", "--harness", "agents"], {
      env: { FCTRY_CORE_PLUGIN: corePlugin },
    });
    expect(agents.code).toBe(0);
    expect(await readFile(join(userHome, ".agents/skills/fctry-knowledge/SKILL.md"), "utf8")).toBe(
      "---\nname: fctry-knowledge\ndescription: The knowledge base\n---\n\n# knowledge\n",
    );
  });

  it("exits 1 when the core plugin lacks an entry skill", async () => {
    await rm(join(corePlugin, "skills/intake"), { recursive: true });
    const result = await run(["skills", "install", "--harness", "agents"], {
      env: { FCTRY_CORE_PLUGIN: corePlugin },
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("The core plugin has no entry skill intake");
  });

  it("exits 2 for an unknown harness", async () => {
    const result = await run(["skills", "install", "--harness", "vim"]);
    expect(result.code).toBe(2);
  });
});

describe("setup", () => {
  let corePlugin: string;
  let bin: string;
  let log: string;

  beforeEach(async () => {
    corePlugin = await writeCorePlugin();
    bin = join(home, "..", "bin");
    log = join(home, "..", "calls.log");
    await mkdir(bin, { recursive: true });
  });

  /** A harness command on the test PATH that records its arguments and exits with `code`. */
  async function fakeCommand(name: string, code = 0): Promise<void> {
    const file = join(bin, name);
    await writeFile(file, `#!/bin/sh\necho "${name} $*" >> '${log}'\nexit ${String(code)}\n`);
    await chmod(file, 0o755);
  }

  const setup = (args: string[]) =>
    run(["setup", ...args], {
      env: { FCTRY_CORE_PLUGIN: corePlugin, PATH: `${bin}:/usr/bin:/bin` },
    });

  const calls = async () => (await readFile(log, "utf8")).trim().split("\n");

  it("asks for --yes when it cannot ask in a terminal", async () => {
    const result = await setup(["--harness", "codex"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("pass --yes");
  });

  it("installs the Claude Code plugin and adds the MCP server through each harness's way", async () => {
    await fakeCommand("claude");
    await fakeCommand("codex");
    await mkdir(join(userHome, ".cursor"), { recursive: true });
    await writeFile(
      join(userHome, ".cursor/mcp.json"),
      JSON.stringify({ mcpServers: { other: { command: "other" } }, theme: "dark" }),
    );
    const result = await setup(["--yes", "--harness", "claude", "codex", "cursor", "omp"]);
    expect(result.code).toBe(0);
    const root = join(home, "harness/claude");
    expect(await calls()).toEqual([
      `claude plugin marketplace add ${root}`,
      "claude plugin install fctry@fctry",
      `codex mcp add fctry --url ${url}/mcp`,
    ]);
    expect(JSON.parse(await readFile(join(userHome, ".cursor/mcp.json"), "utf8"))).toEqual({
      mcpServers: { other: { command: "other" }, fctry: { url: `${url}/mcp` } },
      theme: "dark",
    });
    expect(JSON.parse(await readFile(join(userHome, ".omp/agent/mcp.json"), "utf8"))).toEqual({
      mcpServers: { fctry: { type: "http", url: `${url}/mcp` } },
    });
    expect(await readFile(join(userHome, ".agents/skills/fctry-start/SKILL.md"), "utf8")).toContain(
      "name: fctry-start\n",
    );
    expect(result.stdout).toContain(`✔ The daemon runs at ${url}\n`);
    const backups = (await readdir(join(userHome, ".cursor"))).filter(
      (name) => name !== "mcp.json",
    );
    expect(backups).toEqual([expect.stringMatching(/^mcp\.json\.fctry-\d{8}T\d{6}Z\.bak$/)]);
    expect(JSON.parse(await readFile(join(userHome, ".cursor", backups[0] ?? ""), "utf8"))).toEqual(
      {
        mcpServers: { other: { command: "other" } },
        theme: "dark",
      },
    );
    expect(result.stdout).toContain(
      `✔ Cursor: added the MCP server to ~/.cursor/mcp.json (backup: ~/.cursor/${backups[0] ?? ""})\n`,
    );
  });

  it("prints what it would write and run with --dry-run, and changes nothing", async () => {
    await fakeCommand("codex");
    await mkdir(join(userHome, ".cursor"), { recursive: true });
    const cursor = JSON.stringify({ mcpServers: { other: { command: "other" } } });
    await writeFile(join(userHome, ".cursor/mcp.json"), cursor);
    const result = await setup(["--dry-run", "--harness", "claude", "codex", "cursor"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      `→ Claude Code: would run claude plugin marketplace add ${join(home, "harness/claude")} && claude plugin install fctry@fctry\n`,
    );
    expect(result.stdout).toContain(`→ Codex: would run codex mcp add fctry --url ${url}/mcp\n`);
    expect(result.stdout).toMatch(
      /→ Cursor: would write ~\/\.cursor\/mcp\.json \(backup: ~\/\.cursor\/mcp\.json\.fctry-\d{8}T\d{6}Z\.bak\):\n {4}\{\n/,
    );
    expect(result.stdout).toContain(`"url": "${url}/mcp"`);
    expect(result.stdout).toContain("Dry run: nothing was written or run.\n");
    expect(await readFile(join(userHome, ".cursor/mcp.json"), "utf8")).toBe(cursor);
    expect(await readdir(join(userHome, ".cursor"))).toEqual(["mcp.json"]);
    await expect(readFile(log)).rejects.toThrow();
    await expect(readdir(join(home, "harness"))).rejects.toThrow();
    await expect(readdir(join(userHome, ".agents"))).rejects.toThrow();
  });

  it("takes the harnesses it finds and leaves the MCP server to the user with --no-register", async () => {
    await mkdir(join(userHome, ".codex"), { recursive: true });
    await fakeCommand("opencode");
    const result = await setup(["--yes", "--no-register"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("for Codex, OpenCode\n");
    expect(result.stdout).toContain(`- Codex: run codex mcp add fctry --url ${url}/mcp\n`);
    expect(result.stdout).toContain(`- OpenCode: run opencode mcp add fctry --url ${url}/mcp\n`);
    expect(result.stdout).not.toContain("Claude Code");
  });

  it("exits 1 when a step fails, after doing the others", async () => {
    await fakeCommand("codex", 1);
    await mkdir(join(userHome, ".cursor"), { recursive: true });
    await writeFile(join(userHome, ".cursor/mcp.json"), "{ // not JSON\n");
    const result = await setup(["--yes", "--harness", "codex", "cursor", "gemini", "omp"]);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("✖ `codex mcp add fctry --url");
    expect(result.stdout).toContain(
      `- ~/.cursor/mcp.json was left alone: it is not plain JSON (comments or trailing commas?). Cursor: add "fctry": {"url":"${url}/mcp"} to "mcpServers" in ~/.cursor/mcp.json\n`,
    );
    expect(result.stdout).toContain("✖ gemini is not on PATH.");
    expect(result.stdout).toContain("✔ omp: added the MCP server to ~/.omp/agent/mcp.json\n");
    expect(await readFile(join(userHome, ".cursor/mcp.json"), "utf8")).toBe("{ // not JSON\n");
    expect(result.stderr).toContain("fctry setup finished with problems.");
  });
});

describe("help and completion", () => {
  it("prints the help and the setup hint without arguments", async () => {
    const result = await run([]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Usage: fctry [options] [command]");
    expect(result.stdout).toMatch(/\nNew to fctry\? Run "fctry setup" .*\n$/);
    expect(calls).toEqual([]);
  });

  it("describes each command group and each option from the input schema", async () => {
    const help = await run(["--help"]);
    expect(help.stdout).toMatch(
      /task +Create, find and move tasks through the stages of their\s+process/,
    );
    expect(help.stdout).not.toMatch(/\b\w+ commands\n/);
    const attach = await run(["proof", "attach", "--help"]);
    expect(attach.stdout).toMatch(
      /--kind <value> +screenshot or video \(choices: "screenshot",\s+"video"\)/,
    );
    expect(attach.stdout).toMatch(/id +The task id, like B-14/);
    const scaffold = await run(["error", "list", "--help"]);
    expect(scaffold.stdout).toMatch(/--resolved +true lists resolved errors/);
  });

  it("prints a zsh and a fish script with commands, options and choices", async () => {
    const zsh = await run(["completion", "zsh"]);
    expect(zsh.code).toBe(0);
    expect(zsh.stdout.split("\n")[0]).toBe("#compdef fctry");
    expect(zsh.stdout).toContain(
      "'task:Create, find and move tasks through the stages of their process'",
    );
    expect(zsh.stdout).toContain(
      "'proof attach:--kind') compadd -- 'screenshot' 'video'; return ;;",
    );
    const fish = await run(["completion", "fish"]);
    expect(fish.stdout).toContain(
      "complete -c fctry -n '__fctry_at \\'proof attach\\'' -l kind -x -a 'screenshot video' -d 'screenshot or video'",
    );
    expect(fish.stdout).toContain("complete -c fctry -n '__fctry_at \\'\\'' -a 'completion'");
    expect((await run(["completion", "tcsh"])).code).toBe(2);
  });

  it.each([
    ["fctry ", "up down status open mcp skills setup doctor project task"],
    ["fctry task li", "list"],
    ["fctry --verbose task create --", "--project"],
    ["fctry proof attach B-1 --kind ", "screenshot video"],
    ["fctry completion ", "bash zsh fish"],
    ["fctry task get B-1 ", ""],
  ])("completes %j in bash", async (line, expected) => {
    const script = join(home, "..", "fctry.bash");
    await writeFile(script, (await run(["completion", "bash"])).stdout);
    const words = line.split(" ");
    const probe = [
      `source ${JSON.stringify(script)}`,
      `COMP_WORDS=(${words.map((word) => JSON.stringify(word)).join(" ")})`,
      `COMP_CWORD=${String(words.length - 1)}`,
      "_fctry",
      'printf "%s\\n" "${COMPREPLY[@]}"',
    ].join("\n");
    const { stdout } = await promisify(execFile)("bash", ["-c", probe]);
    const offered = stdout.split("\n").filter((word) => word !== "");
    for (const word of expected.split(" ").filter((w) => w !== "")) expect(offered).toContain(word);
    if (expected === "") expect(offered).toEqual([]);
  });
});

describe("the daemon of another home", () => {
  beforeEach(async () => {
    await rm(join(home, "run/daemon.json"));
    await writeFile(join(home, "config.json"), JSON.stringify({ port }));
  });

  it("is not used: the CLI names the home that owns the port and how to start its own", async () => {
    reportedHome = "/elsewhere/.fctry";
    const message = `Port ${String(port)} is used by the fctry daemon of /elsewhere/.fctry. Start this home's daemon on another port: "fctry up --port <n>".\n`;
    expect(await run(["task", "get", "B-1"])).toEqual({ code: 3, stdout: "", stderr: message });
    expect(await run(["status"])).toEqual({ code: 3, stdout: "", stderr: message });
    expect(calls).toEqual([]);
  });

  it("is used when it reports this home, found by the configured port", async () => {
    const result = await run(["task", "get", "B-1"]);
    expect(result.code).toBe(0);
    expect(calls.map((call) => call.name)).toEqual(["task.get"]);
  });

  it("without a reported home is ours only as the daemon of run/daemon.json", async () => {
    reportedHome = undefined;
    const foreign = await run(["task", "get", "B-1"]);
    expect(foreign.code).toBe(3);
    expect(foreign.stderr).toContain("of another home (an older fctry that does not report which)");
    await writeDaemonInfo(port);
    expect((await run(["task", "get", "B-1"])).code).toBe(0);
  });
});

describe("doctor", () => {
  const doctor = () => run(["doctor"], { env: { PATH: "/usr/bin:/bin" } });

  beforeEach(() => {
    replies.set("project.list", { status: 200, body: { ok: true, result: [] } });
    replies.set("error.list", { status: 200, body: { ok: true, result: [] } });
    replies.set("plugin.list", {
      status: 200,
      body: {
        ok: true,
        result: [
          { id: "core", state: "enabled", error: null, approvalReason: null },
          {
            id: "knowledge",
            state: "error",
            error: 'Unrecognized key: "entrySkill"',
            approvalReason: null,
          },
          {
            id: "github",
            state: "needs_approval",
            error: null,
            approvalReason: "Changed since approval: server.mjs.",
          },
        ],
      },
    });
  });

  it("checks the harnesses, plugins, errors and projects, each problem with its next step", async () => {
    replies.set("error.list", {
      status: 200,
      body: {
        ok: true,
        result: [
          {
            id: "E1",
            ts: "2026-12-09T10:00:00.000Z",
            projectId: null,
            taskId: null,
            source: "agent",
            message: "boom",
            detail: null,
            resolvedAt: null,
          },
        ],
      },
    });
    await mkdir(join(userHome, ".cursor"), { recursive: true });
    await writeFile(
      join(userHome, ".cursor/mcp.json"),
      JSON.stringify({ mcpServers: { fctry: { url: "http://127.0.0.1:1/mcp" } } }),
    );
    await mkdir(join(userHome, ".codex"), { recursive: true });
    await writeFile(
      join(userHome, ".codex/config.toml"),
      `model = "o3"\n\n[mcp_servers.fctry]\nurl = "${url}/mcp"\n\n[other]\nurl = "x"\n`,
    );
    await mkdir(join(userHome, ".agents/skills/fctry-start"), { recursive: true });
    await writeFile(
      join(userHome, ".agents/skills/fctry-start/SKILL.md"),
      "---\nname: fctry-start\n---\n",
    );
    await mkdir(join(userHome, ".gemini"), { recursive: true });

    const result = await doctor();
    expect(result.code).toBe(1);
    const lines = result.stdout.split("\n");
    expect(lines).toContain(`✔ Codex: entry skills and the MCP server ${url}/mcp`);
    expect(lines).toContain(
      `✖ Cursor: the MCP server points to http://127.0.0.1:1/mcp, the daemon serves ${url}/mcp. Run "fctry setup --harness cursor".`,
    );
    expect(lines).toContain(
      '✖ Gemini CLI: the fctry MCP server is not registered. Run "fctry setup --harness gemini".',
    );
    expect(lines).toContain(
      '✖ plugin knowledge: Unrecognized key: "entrySkill". Fix it, then run "fctry plugin reload knowledge".',
    );
    expect(lines).toContain(
      '- plugin github waits for approval. Changed since approval: server.mjs. Check its files on the Plugins page, then approve it there or with "fctry plugin approve github".',
    );
    expect(lines).toContain(
      '- 1 open error. See "fctry error list"; mark one handled with "fctry error resolve <id>".',
    );
    expect(lines).toContain('- No project yet. Add a repository: "fctry project add <path>".');
  });

  it("checks the selected terminal client only through an active herdr plugin", async () => {
    const plugin = (state: string) =>
      replies.set("plugin.list", {
        status: 200,
        body: { ok: true, result: [{ id: "herdr", state, error: null }] },
      });
    plugin("disabled");
    const disabled = await doctor();
    expect(disabled.stdout).not.toContain("herdr");
    expect(calls.some((call) => call.name === "herdr.status")).toBe(false);
    plugin("enabled");
    replies.set("herdr.status", {
      status: 200,
      body: {
        ok: true,
        result: {
          available: true,
          enabled: true,
          client: "herdr-app",
          version: "herdr-app 0.1 with hc 0.2",
        },
      },
    });
    const enabled = await doctor();
    expect(enabled.stdout).toContain("✔ herdr-app 0.1 with hc 0.2");
    expect(calls.filter((call) => call.name === "herdr.status")).toHaveLength(1);
  });

  it("fails when no harness is set up for fctry", async () => {
    replies.set("plugin.list", { status: 200, body: { ok: true, result: [] } });
    const result = await doctor();
    expect(result.code).toBe(1);
    expect(result.stdout).toContain(
      '✖ No agent harness is set up for fctry, so agents do not see it. Run "fctry setup".\n',
    );
    expect(result.stdout).toContain("✔ plugins: 0 enabled, none with problems\n");
    expect(result.stdout).toContain("✔ no open errors\n");
  });
});

describe("who runs the CLI", () => {
  const actorOf = async (options: Parameters<typeof run>[1]) => {
    calls = [];
    expect((await run(["task", "get", "B-1"], options)).code).toBe(0);
    return calls[0]?.actor;
  };

  it("is a person (cli) only with a terminal on standard input and no agent marker", async () => {
    expect(await actorOf({ person: true })).toBe("cli");
    expect(await actorOf({})).toBe("agent");
    expect(await actorOf({ tty: true })).toBe("agent");
  });

  it.each(AGENT_MARKERS.map(({ name }) => name))("is an agent when %s is set", async (name) => {
    expect(await actorOf({ person: true, env: { [name]: "1" } })).toBe("agent");
    expect(await actorOf({ person: true, env: { [name]: " " } })).toBe("cli");
  });

  it("is never raised to a person by the environment", async () => {
    for (const value of ["human", "cli", "ui"]) {
      expect(await actorOf({ person: true, env: { FCTRY_ACTOR: value } })).toBe("agent");
      expect(await actorOf({ env: { FCTRY_ACTOR: value } })).toBe("agent");
    }
  });

  it("says how a person takes a human's decision that an agent call was refused", async () => {
    replies.set("task.resolve", {
      status: 403,
      body: {
        ok: false,
        error: { code: "forbidden_actor", message: "Only a human can run task.resolve." },
      },
    });
    const refused = await run(["task", "resolve", "B-1", "--action", "override", "--note", "x"]);
    expect(refused).toEqual({
      code: 1,
      stdout: "",
      stderr: [
        "forbidden_actor: Only a human can run task.resolve.",
        "This is a human's decision. fctry ran this command as an agent (standard input is not a terminal).",
        "A person takes it by running the same command in their own terminal, or on the task's page in the web UI. An agent reports this and stops.",
        "",
      ].join("\n"),
    });
    const marked = await run(["task", "resolve", "B-1", "--action", "override", "--note", "x"], {
      person: true,
      env: { CLAUDECODE: "1" },
    });
    expect(marked.stderr).toContain("as an agent (CLAUDECODE is set)");
    const person = await run(["task", "resolve", "B-1", "--action", "override", "--note", "x"], {
      person: true,
    });
    expect(person.stderr).toBe("forbidden_actor: Only a human can run task.resolve.\n");
  });

  it("explains a failed actor.human guard, but not a worker session refused as reviewer", async () => {
    replies.set("task.advance", {
      status: 409,
      body: {
        ok: false,
        error: { code: "guard_failed", message: "F-1 cannot move", reasons: [HUMAN_STEP_REASON] },
      },
    });
    expect((await run(["task", "advance", "F-1"])).stderr).toContain("This is a human's decision.");
    replies.set("review.submit", {
      status: 403,
      body: {
        ok: false,
        error: { code: "forbidden_actor", message: "The author does not review its own work." },
      },
    });
    const review = await run([
      "review",
      "submit",
      "B-1",
      "--session-id",
      "S-1",
      "--verdict",
      "approve",
      "--json",
      '{"findings":[]}',
    ]);
    expect(review.stderr).toBe("forbidden_actor: The author does not review its own work.\n");
  });
});
