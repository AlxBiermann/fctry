import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  ERROR_CODES,
  FctryError,
  defineCommand,
  errorCodeSchema,
  pluginApprovedShaKey,
} from "@fctry/core";
import type { ErrorCode } from "@fctry/core";
import { createEngine, modules, recordError } from "@fctry/engine";
import type { Engine } from "@fctry/engine";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createApi } from "./api.ts";
import type { DaemonApi } from "./api.ts";
import { migrationsDirIn } from "./engine.ts";
import { createMcpEndpoint } from "./mcp.ts";

const CORE_PLUGIN_DIR = resolve(import.meta.dirname, "../../../../plugins/core");
const PORT = 4791;
const BASE = `http://127.0.0.1:${String(PORT)}`;

let root: string;
let engine: Engine;
let api: DaemonApi;

const probeInput = z.strictObject({ code: z.string().optional() });
const errorResponse = z.object({ error: z.object({ code: z.string(), message: z.string() }) });
const resultResponse = z.object({ result: z.unknown() });
const eventShape = z.object({ id: z.number(), type: z.string() });
const toolList = z.object({ result: z.object({ tools: z.array(z.object({ name: z.string() })) }) });
const promptList = z.object({
  result: z.object({ prompts: z.array(z.object({ name: z.string() })) }),
});

function bodyReader(response: Response): ReadableStreamDefaultReader<Uint8Array> {
  if (response.body === null) throw new Error("the response has no body");
  return response.body.getReader();
}

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "fctry-daemon-")));
  engine = await createEngine({
    home: join(root, "home"),
    corePluginDir: CORE_PLUGIN_DIR,
    modules,
    version: "9.9.9",
  });
  api = createApi({ engine: () => Promise.resolve(engine), port: () => PORT, keepAliveMs: 50 });

  // A plugin command that throws the error code it is given, or reports the actor it ran as.
  engine.commands.register({
    pluginId: "probe",
    definition: defineCommand({
      name: "probe.run",
      description: "Throws the given error code or echoes the actor",
      input: probeInput,
      output: z.unknown(),
      mcp: false,
    }),
    handler: (input, ctx) => {
      const { code } = probeInput.parse(input);
      if (code === "crash") throw new Error("boom");
      if (code !== undefined) {
        throw new FctryError(errorCodeSchema.parse(code), `failed with ${code}`, ["first reason"]);
      }
      return { actor: ctx.actor };
    },
  });
});

afterAll(async () => {
  await engine.close();
  rmSync(root, { recursive: true, force: true });
});

function request(path: string, init: RequestInit & { host?: string } = {}): Request {
  const headers = new Headers(init.headers);
  headers.set("host", init.host ?? `127.0.0.1:${String(PORT)}`);
  return new Request(`${BASE}${path}`, { ...init, headers });
}

function rpc(name: string, input: unknown, headers: Record<string, string> = {}): Request {
  return request(`/api/rpc/${name}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(input),
  });
}

describe("/api/rpc", () => {
  it("answers a command with its result", async () => {
    const response = await api.rpc(rpc("project.list", {}));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, result: [] });
  });

  const statuses: Record<ErrorCode, number> = {
    invalid_input: 400,
    not_found: 404,
    guard_failed: 409,
    conflict: 409,
    forbidden_actor: 403,
    herdr_unavailable: 503,
    plugin_error: 500,
    internal: 500,
  };
  it.each(ERROR_CODES)("answers %s with its HTTP status and body", async (code) => {
    const response = await api.rpc(rpc("probe.run", { code }));
    expect(response.status).toBe(statuses[code]);
    expect(await response.json()).toEqual({
      ok: false,
      error: { code, message: `failed with ${code}`, reasons: ["first reason"] },
    });
  });

  it("reports schema errors as invalid_input with dotted paths", async () => {
    const response = await api.rpc(rpc("task.get", { id: 7 }));
    expect(response.status).toBe(400);
    const body = errorResponse.parse(await response.json());
    expect(body.error.code).toBe("invalid_input");
    expect(body.error.message).toMatch(/^id: /);
  });

  it("answers an unknown command and malformed JSON", async () => {
    const unknown = await api.rpc(rpc("nope.nothing", {}));
    expect(unknown.status).toBe(404);
    const malformed = await api.rpc(
      request("/api/rpc/project.list", { method: "POST", body: "{not json" }),
    );
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  });

  it("wraps an unexpected handler crash as internal", async () => {
    const response = await api.rpc(rpc("probe.run", { code: "crash" }));
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: { code: "internal", message: "probe.run failed: boom" },
    });
  });

  it("maps the actor header: missing is agent, ui, cli and agent as sent", async () => {
    const actorOf = async (headers: Record<string, string>) =>
      resultResponse.parse(await (await api.rpc(rpc("probe.run", {}, headers))).json()).result;
    expect(await actorOf({})).toEqual({ actor: "agent" });
    expect(await actorOf({ "x-fctry-actor": "ui" })).toEqual({ actor: "ui" });
    expect(await actorOf({ "x-fctry-actor": "cli" })).toEqual({ actor: "cli" });
    expect(await actorOf({ "x-fctry-actor": "agent" })).toEqual({ actor: "agent" });
  });

  it("refuses an actor header that names the daemon or a plugin", async () => {
    for (const actor of ["system", "plugin:probe", "human"]) {
      const response = await api.rpc(rpc("probe.run", {}, { "x-fctry-actor": actor }));
      expect(response.status).toBe(400);
    }
  });

  it("runs a hook's call at the depth of its chain of plugin events", async () => {
    const dir = join(root, "deep");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "fctry-plugin.json"),
      JSON.stringify({
        schema: 1,
        id: "deep",
        name: "deep",
        version: "0.1.0",
        server: "server.mjs",
      }),
    );
    writeFileSync(
      join(dir, "server.mjs"),
      `export default function (fctry) {
  fctry.commands.register({
    name: "deep.fire",
    description: "Fire.",
    input: fctry.z.strictObject({}),
    handler: () => ({ depth: fctry.emit("fired").data.depth }),
  });
}
`,
    );
    await engine.invoke("plugin.add", { path: dir }, "cli");
    await engine.invoke("plugin.approve", { id: "deep" }, "cli");
    const fire = async (headers: Record<string, string>): Promise<unknown> =>
      (await api.rpc(rpc("deep.fire", {}, headers))).json();
    expect(await fire({})).toEqual({ ok: true, result: { depth: 0 } });
    expect(await fire({ "x-fctry-event-depth": "1" })).toEqual({ ok: true, result: { depth: 2 } });
    expect(await fire({ "x-fctry-event-depth": "3" })).toMatchObject({
      ok: false,
      error: {
        code: "internal",
        message: expect.stringContaining("would follow 4 plugin events") as unknown,
      },
    });
    for (const depth of ["9", "", "1.5", "-1"]) {
      expect(await fire({ "x-fctry-event-depth": depth })).toMatchObject({
        ok: false,
        error: { code: "invalid_input" },
      });
    }
  });

  it("loads a plugin outside the chain of the call that reloads it", async () => {
    const dir = join(root, "boot");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "fctry-plugin.json"),
      JSON.stringify({
        schema: 1,
        id: "boot",
        name: "boot",
        version: "0.1.0",
        server: "server.mjs",
      }),
    );
    // The module's own timer runs in the context the module was loaded in.
    writeFileSync(
      join(dir, "server.mjs"),
      `export default function (fctry) {
  const timer = setTimeout(() => fctry.emit("booted"), 0);
  fctry.onUnload(() => clearTimeout(timer));
}
`,
    );
    await engine.invoke("plugin.add", { path: dir }, "cli");
    await engine.invoke("plugin.approve", { id: "boot" }, "cli");
    const booted = () =>
      engine.store.events
        .since(0, 10_000)
        .flatMap((event) =>
          event.type === "plugin.event" && event.data.name === "boot.booted"
            ? [event.data.depth]
            : [],
        );
    await vi.waitFor(() => {
      expect(booted()).toEqual([0]);
    });
    const reload = await api.rpc(
      rpc("plugin.reload", { id: "boot" }, { "x-fctry-actor": "cli", "x-fctry-event-depth": "2" }),
    );
    expect(reload.status).toBe(200);
    await vi.waitFor(() => {
      expect(booted()).toEqual([0, 0]);
    });
  });

  it("refuses a human command from an agent or an unnamed caller and allows it for the CLI", async () => {
    const asAgent = await api.rpc(
      rpc("plugin.approve", { id: "ghost" }, { "x-fctry-actor": "agent" }),
    );
    expect(asAgent.status).toBe(403);
    expect(await asAgent.json()).toMatchObject({ error: { code: "forbidden_actor" } });
    const unnamed = await api.rpc(rpc("plugin.approve", { id: "ghost" }));
    expect(unnamed.status).toBe(403);
    const asCli = await api.rpc(rpc("plugin.approve", { id: "ghost" }, { "x-fctry-actor": "cli" }));
    expect(asCli.status).not.toBe(403);
  });
});

describe("Host and Origin checks", () => {
  const targets = (): [string, (r: Request) => Promise<Response>, () => RequestInit][] => [
    ["rpc", api.rpc, () => ({ method: "POST", body: "{}" })],
    ["events", api.events, () => ({})],
    ["mcp", api.mcp, () => ({ method: "POST", body: "{}" })],
    ["health", api.health, () => ({})],
    ["diffBlob", api.diffBlob, () => ({})],
  ];
  const paths: Record<string, string> = {
    rpc: "/api/rpc/project.list",
    events: "/api/events",
    mcp: "/mcp",
    health: "/api/health",
    diffBlob: "/api/diff-blob?id=B-1&path=a.png&side=new",
  };

  it("answers 403 to a foreign Origin", async () => {
    for (const [name, handler, init] of targets()) {
      const response = await handler(
        request(paths[name] ?? "", { ...init(), headers: { origin: "http://evil.example" } }),
      );
      expect(response.status, name).toBe(403);
    }
  });

  it("answers 403 to an Origin on the right host with another port or scheme", async () => {
    for (const origin of [
      `http://127.0.0.1:${String(PORT + 1)}`,
      `https://localhost:${String(PORT)}`,
      "null",
    ]) {
      const response = await api.rpc(rpc("project.list", {}, { origin }));
      expect(response.status, origin).toBe(403);
    }
  });

  it("answers 403 to a foreign Host", async () => {
    for (const [name, handler, init] of targets()) {
      for (const host of [
        "evil.example",
        `127.0.0.1:${String(PORT + 1)}`,
        `attacker.test:${String(PORT)}`,
      ]) {
        const response = await handler(request(paths[name] ?? "", { ...init(), host }));
        expect(response.status, `${name} ${host}`).toBe(403);
      }
    }
  });

  it("lets the daemon's own origin and localhost through", async () => {
    const response = await api.rpc(
      request("/api/rpc/project.list", {
        method: "POST",
        body: "{}",
        host: `localhost:${String(PORT)}`,
        headers: { origin: `http://localhost:${String(PORT)}` },
      }),
    );
    expect(response.status).toBe(200);
  });
});

describe("/api/health", () => {
  it("reports the version, pid and home", async () => {
    const response = await api.health(request("/api/health"));
    expect(await response.json()).toEqual({
      ok: true,
      version: "9.9.9",
      pid: process.pid,
      home: engine.home,
    });
  });
});

describe("/api/diff-blob", () => {
  it.each([
    ["an unknown task", "?id=B-999&path=a.png&side=new"],
    ["a missing path", "?id=B-1&side=new"],
    ["an unknown side", "?id=B-1&path=a.png&side=both"],
  ])("answers 404 for %s", async (_name, query) => {
    const response = await api.diffBlob(request(`/api/diff-blob${query}`));
    expect(response.status).toBe(404);
  });

  it("serves the working-tree bytes of a changed image as an attachment", async () => {
    // An engine of its own: the project this test adds must not show up in other tests' lists.
    const own = await createEngine({
      home: join(root, "diff-blob-home"),
      corePluginDir: CORE_PLUGIN_DIR,
      modules,
      version: "9.9.9",
    });
    try {
      const ownApi = createApi({ engine: () => Promise.resolve(own), port: () => PORT });
      const repo = join(root, "pics");
      const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
      execFileSync("git", ["init", "-q", "-b", "main", repo]);
      git("config", "user.email", "test@example.com");
      git("config", "user.name", "Test");
      writeFileSync(join(repo, "README.md"), "pics\n");
      git("add", ".");
      git("commit", "-q", "-m", "init");
      await own.invoke("project.add", { path: repo }, "cli");
      const spec = [
        "## Goal",
        "Demo",
        "",
        "## Scope",
        "`src/**`",
        "",
        "## Proof criteria",
        "- **P1** ok file exists: `test -f ok.txt` exits 0",
        "",
      ].join("\n");
      const { id } = z
        .object({ id: z.string() })
        .parse(
          await own.invoke(
            "task.create",
            { project: "pics", kind: "build", title: "Shot", spec },
            "cli",
          ),
        );
      const brief = z
        .object({ task: z.object({ worktree: z.object({ path: z.string() }) }) })
        .parse(await own.invoke("task.start", { id }, "agent"));
      const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]);
      writeFileSync(join(brief.task.worktree.path, "shot.png"), bytes);

      const response = await ownApi.diffBlob(
        request(
          `/api/diff-blob?${new URLSearchParams({ id, path: "shot.png", side: "new" }).toString()}`,
        ),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/octet-stream");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(Buffer.from(await response.arrayBuffer()).equals(bytes)).toBe(true);
    } finally {
      await own.close();
    }
  });
});

describe("/api/artifacts and /api/transcripts", () => {
  beforeAll(() => {
    mkdirSync(join(engine.home, "artifacts", "B-1"), { recursive: true });
    writeFileSync(join(engine.home, "artifacts", "B-1", "clip.mp4"), Buffer.from("0123456789"));
    mkdirSync(join(engine.home, "transcripts", "B-1"), { recursive: true });
    writeFileSync(join(engine.home, "transcripts", "B-1", "P1.txt"), "ok\n");
    writeFileSync(join(root, "secret.txt"), "secret");
    symlinkSync(join(root, "secret.txt"), join(engine.home, "artifacts", "B-1", "link.txt"));
  });

  it("serves a file with its content type", async () => {
    const response = await api.transcripts(request("/api/transcripts/B-1/P1.txt"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await response.text()).toBe("ok\n");
  });

  it("serves byte ranges of a video", async () => {
    const partial = await api.artifacts(
      request("/api/artifacts/B-1/clip.mp4", { headers: { range: "bytes=2-5" } }),
    );
    expect(partial.status).toBe(206);
    expect(partial.headers.get("content-type")).toBe("video/mp4");
    expect(partial.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(await partial.text()).toBe("2345");
    const suffix = await api.artifacts(
      request("/api/artifacts/B-1/clip.mp4", { headers: { range: "bytes=-3" } }),
    );
    expect(await suffix.text()).toBe("789");
    const outside = await api.artifacts(
      request("/api/artifacts/B-1/clip.mp4", { headers: { range: "bytes=20-" } }),
    );
    expect(outside.status).toBe(416);
    expect(outside.headers.get("content-range")).toBe("bytes */10");
  });

  it.each([
    ["artifacts", "/api/artifacts/..%2Ffctry.db"],
    ["artifacts", "/api/artifacts/B-1/..%2F..%2F..%2Fsecret.txt"],
    ["artifacts", "/api/artifacts/%2e%2e/transcripts/B-1/P1.txt"],
    ["artifacts", "/api/artifacts/B-1/link.txt"],
    ["artifacts", "/api/artifacts/B-1"],
    ["artifacts", "/api/artifacts/B-1/missing.png"],
    ["transcripts", "/api/transcripts/..%2F..%2Fsecret.txt"],
    ["transcripts", "/api/transcripts/B-1/%2e%2e%2f..%2Ffctry.db"],
  ] as const)("answers 404 for %s %s", async (kind, path) => {
    const response = await api[kind](request(path));
    expect(response.status).toBe(404);
  });
});

async function readUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  done: (text: string) => boolean,
): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  while (!done(text)) {
    const chunk = await reader.read();
    if (chunk.done) break;
    text += decoder.decode(chunk.value, { stream: true });
  }
  return text;
}

/** The first lines of a stream that delivers after `id`. */
const cursor = (id: number): string => `id: ${String(id)}\nevent: cursor\ndata: ${String(id)}\n\n`;

describe("/api/events", () => {
  it("starts with the cursor, then delivers an event appended after connect, with its id, and keep-alives", async () => {
    recordError(engine, "test", new Error("before connect"));
    const latest = engine.store.events.latestId();
    const controller = new AbortController();
    const response = await api.events(request("/api/events", { signal: controller.signal }));
    expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    const reader = bodyReader(response);
    recordError(engine, "test", new Error("after connect"));
    const text = await readUntil(
      reader,
      (t) => t.includes("after connect") && t.includes(": keep-alive"),
    );
    expect(text.startsWith(cursor(latest))).toBe(true);
    const data = text.split("\n").filter((line) => line.startsWith("data: {"));
    expect(data).toHaveLength(1);
    const event = eventShape.parse(JSON.parse((data[0] ?? "").slice(6)));
    expect(event.type).toBe("error.reported");
    expect(text).toContain(`id: ${String(event.id)}\ndata: `);
    expect(text).not.toContain("before connect");
    controller.abort();
    expect((await reader.read()).done).toBe(true);
  });

  it("replays events after since, then stays live", async () => {
    const first = engine.store.events.latestId();
    recordError(engine, "test", new Error("replayed"));
    const controller = new AbortController();
    const response = await api.events(
      request(`/api/events?since=${String(first)}`, { signal: controller.signal }),
    );
    const reader = bodyReader(response);
    const replayed = await readUntil(reader, (t) => t.includes("replayed"));
    expect(replayed.startsWith(cursor(first))).toBe(true);
    expect(replayed).toContain("replayed");
    recordError(engine, "test", new Error("live"));
    expect(await readUntil(reader, (t) => t.includes("live"))).toContain("live");
    controller.abort();
  });

  it("resumes after Last-Event-ID even when the URL still carries an older since", async () => {
    const old = engine.store.events.latestId();
    recordError(engine, "test", new Error("already received"));
    const received = engine.store.events.latestId();
    recordError(engine, "test", new Error("missed while away"));
    const controller = new AbortController();
    const response = await api.events(
      request(`/api/events?since=${String(old)}`, {
        signal: controller.signal,
        headers: { "last-event-id": String(received) },
      }),
    );
    const text = await readUntil(bodyReader(response), (t) => t.includes("missed while away"));
    expect(text.startsWith(cursor(received))).toBe(true);
    expect(text).toContain("missed while away");
    expect(text).not.toContain("already received");
    controller.abort();
  });

  it("treats an id beyond the latest (another store) as the latest and delivers what follows", async () => {
    const latest = engine.store.events.latestId();
    const controller = new AbortController();
    const response = await api.events(
      request(`/api/events?since=${String(latest + 1000)}`, { signal: controller.signal }),
    );
    const reader = bodyReader(response);
    recordError(engine, "test", new Error("after the swap"));
    const text = await readUntil(reader, (t) => t.includes("after the swap"));
    expect(text.startsWith(cursor(latest))).toBe(true);
    controller.abort();
  });

  it("refuses an invalid since", async () => {
    const response = await api.events(request("/api/events?since=abc"));
    expect(response.status).toBe(400);
  });
});

describe("/api/plugins/<id>/ui.mjs", () => {
  const ui = "customElements.define('fctry-demo-card', class extends HTMLElement {});\n";
  let dir: string;

  beforeAll(() => {
    dir = join(root, "demo");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "fctry-plugin.json"),
      JSON.stringify({ schema: 1, id: "demo", name: "Demo", version: "0.1.0", ui: "ui.mjs" }),
    );
    writeFileSync(join(dir, "ui.mjs"), ui);
  });

  const upsert = (approved: boolean) =>
    engine.store.plugins.upsert({
      id: "demo",
      scope: "global",
      projectId: null,
      path: dir,
      version: "0.1.0",
      enabled: true,
      approved,
      state: "enabled",
      error: null,
      loadedAt: null,
    });
  const get = () => api.pluginUi(request("/api/plugins/demo/ui.mjs"));

  it("answers 404 for an unknown plugin and an unapproved plugin", async () => {
    expect((await get()).status).toBe(404);
    upsert(false);
    expect((await get()).status).toBe(404);
  });

  it("serves an approved plugin's module, and 404 once the file changed", async () => {
    upsert(true);
    const sha = createHash("sha256").update(ui).digest("hex");
    engine.store.meta.set(
      pluginApprovedShaKey("demo"),
      JSON.stringify({ files: { "ui.mjs": sha } }),
    );
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(await response.text()).toBe(ui);
    writeFileSync(join(dir, "ui.mjs"), `${ui}// changed\n`);
    expect((await get()).status).toBe(404);
  });

  it("answers 404 for a disabled plugin", async () => {
    engine.store.plugins.update("demo", { enabled: false, state: "disabled" });
    expect((await get()).status).toBe(404);
  });
});

/** The JSON-RPC message of a response that is JSON or a server-sent event stream. */
async function jsonRpc(response: Response): Promise<unknown> {
  const text = await response.text();
  const data = text.split("\n").find((line) => line.startsWith("data: "));
  return JSON.parse(data === undefined ? text : data.slice(6));
}

describe("/mcp", () => {
  const post = (body: unknown) =>
    api.mcp(
      request("/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-06-18",
        },
        body: JSON.stringify(body),
      }),
    );

  it("initializes and lists the agent tools", async () => {
    const init = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "0" },
      },
    });
    expect(init.status).toBe(200);
    expect(await jsonRpc(init)).toMatchObject({ result: { serverInfo: { name: "fctry" } } });

    const list = await post({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const names = toolList.parse(await jsonRpc(list)).result.tools.map((tool) => tool.name);
    expect(names).toContain("task_start");
    expect(names).not.toContain("plugin_approve");
  });

  it("offers the entry skill of an enabled plugin as a prompt", async () => {
    const dir = join(root, "handbook");
    mkdirSync(join(dir, "skills", "handbook"), { recursive: true });
    writeFileSync(
      join(dir, "fctry-plugin.json"),
      JSON.stringify({
        schema: 1,
        id: "handbook",
        name: "Handbook",
        version: "1",
        entrySkill: true,
      }),
    );
    writeFileSync(
      join(dir, "skills", "handbook", "SKILL.md"),
      "---\nname: handbook\ndescription: Read the handbook\n---\n\n# Handbook\n\nOpen it.\n",
    );
    const promptNames = async () => {
      const list = await post({ jsonrpc: "2.0", id: 4, method: "prompts/list", params: {} });
      return promptList.parse(await jsonRpc(list)).result.prompts.map((prompt) => prompt.name);
    };
    expect(await promptNames()).not.toContain("handbook");
    await engine.invoke("plugin.add", { path: dir }, "cli");
    await engine.invoke("plugin.enable", { id: "handbook" }, "cli");
    try {
      expect(await promptNames()).toEqual(expect.arrayContaining(["start", "handbook"]));
      const got = await post({
        jsonrpc: "2.0",
        id: 5,
        method: "prompts/get",
        params: { name: "handbook", arguments: { args: "chapter 2\nSummarise the examples." } },
      });
      expect(await jsonRpc(got)).toMatchObject({
        result: {
          description: "Read the handbook",
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: "# Handbook\n\nOpen it.\n\n## User request\n\nchapter 2\nSummarise the examples.",
              },
            },
          ],
        },
      });
    } finally {
      await engine.invoke("plugin.remove", { id: "handbook" }, "cli");
    }
    expect(await promptNames()).not.toContain("handbook");
  });

  it("runs tools as the agent", async () => {
    const call = await post({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "project_list", arguments: {} },
    });
    expect(await jsonRpc(call)).toMatchObject({
      result: { content: [{ type: "text", text: "[]" }] },
    });
  });
});

describe("/mcp tools/list_changed", () => {
  const toolCommand = (name: string, mcp: boolean) => ({
    pluginId: "toolprobe",
    definition: defineCommand({
      name,
      description: "A plugin tool",
      input: z.strictObject({}),
      output: z.unknown(),
      mcp,
    }),
    handler: () => null,
  });

  it("is sent when the MCP plugin tools change, and only then", async () => {
    const endpoint = await createMcpEndpoint(engine);
    const kinds: string[] = [];
    const stop = endpoint.bus.subscribe((event) => kinds.push(event.kind));
    const toolsChanged = () => kinds.filter((kind) => kind === "tools_list_changed").length;
    try {
      // A command agents cannot call changes no tool list.
      engine.commands.register(toolCommand("toolprobe.hidden", false));
      expect(toolsChanged()).toBe(0);

      engine.commands.register(toolCommand("toolprobe.ping", true));
      expect(toolsChanged()).toBe(1);

      // Disabling or removing a plugin drops its commands.
      engine.commands.removePlugin("toolprobe");
      expect(toolsChanged()).toBe(2);

      // A closed endpoint no longer listens.
      await endpoint.close();
      engine.commands.register(toolCommand("toolprobe.ping", true));
      expect(toolsChanged()).toBe(2);
    } finally {
      stop();
      engine.commands.removePlugin("toolprobe");
    }
  });
});

describe("migrationsDirIn", () => {
  it("prefers the package's migrations, then the workspace's, else none", () => {
    const pkg = join(root, "layout-package");
    mkdirSync(join(pkg, "migrations"), { recursive: true });
    mkdirSync(join(pkg, "packages", "engine", "migrations"), { recursive: true });
    expect(migrationsDirIn(pkg)).toBe(join(pkg, "migrations"));

    const workspace = join(root, "layout-workspace");
    mkdirSync(join(workspace, "packages", "engine", "migrations"), { recursive: true });
    expect(migrationsDirIn(workspace)).toBe(join(workspace, "packages", "engine", "migrations"));

    const bare = join(root, "layout-bare");
    mkdirSync(bare, { recursive: true });
    expect(migrationsDirIn(bare)).toBeNull();
  });
});
