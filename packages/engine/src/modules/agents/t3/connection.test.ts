import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, statSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pluginApprovedShaKey, type CommandName, type CommandOutput } from "@fctry/core";
import { localEndpoint } from "../../../../../../plugins/t3/auth.ts";
import { createEngine, settled } from "../../../engine.ts";
import type { Engine } from "../../../types.ts";
import { hostOf, pluginsModule } from "../../plugins/index.ts";
import { tasksModule } from "../../tasks/index.ts";
import { CORE_PLUGIN_DIR, fixture, SPEC, type Fixture } from "../../tasks/test-helpers.ts";
import { agentsModule } from "../index.ts";

const modules = [tasksModule, pluginsModule, agentsModule];
const role = { instanceId: "local", model: "fixture" };
const id = "B-1";
const secret = randomUUID();
const scopes = ["orchestration:read", "orchestration:operate"];

// A real loopback issuer and MCP transport. The fake server never starts a provider or
// touches a real T3 profile. Exercise the SDK, callback and daemon together across restart.
async function testServer(repo: string) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const tokens: URLSearchParams[] = [];
  const revoked: URLSearchParams[] = [];
  const headers: { authorized: boolean; mode: string | undefined }[] = [];
  const state = {
    scope: scopes.join(" "),
    rejected: false,
    hostile: false,
    answered: false,
    model: role.model,
    workspace: "",
    activeRunId: "turn",
    grantLifetime: 3600,
    catalog: true,
    holdCatalog: false,
  };
  const thread = { threadId: "thread", projectId: "test-project" };
  function answer(name: string, args: Record<string, unknown>) {
    calls.push({ name, args });
    switch (name) {
      case "t3_project_list":
        return {
          projects: [{ id: thread.projectId, workspaceRoot: repo, defaultModelSelection: null }],
          nextCursor: null,
        };
      case "orchestrator_capabilities":
        return state.catalog
          ? {
              providers: [
                {
                  providerInstanceId: "local",
                  displayName: "Provider",
                  models: [{ id: "fixture", label: "Test", extra: secret }],
                  constraints: [secret],
                },
                { providerInstanceId: "other", runtimeModes: ["auto"], models: [] },
              ],
            }
          : null;
      case "t3_thread_launch":
        state.workspace = (args.workspaceStrategy as { worktreePath: string }).worktreePath;
        return { ...thread, runId: state.activeRunId, status: "preparing", modelSelection: role };
      case "t3_thread_read":
        return {
          thread: {
            ...thread,
            providerInstanceId: role.instanceId,
            model: state.model,
            worktreePath: state.workspace,
            status: state.answered ? "completed" : "running",
            runtimeMode: "approval-required",
            activeRunId: state.answered ? null : state.activeRunId,
            latestRunId: state.activeRunId,
            pendingRequestCount: state.answered ? 0 : 1,
            pendingQuestionRequestIds: state.answered ? [] : ["question"],
          },
          items: state.answered
            ? [
                {
                  type: "assistant_message",
                  itemId: "reply",
                  position: 2,
                  runId: state.activeRunId,
                  text: "Done.",
                },
              ]
            : [],
          recentRuns: [],
          hasMore: false,
          nextPosition: null,
        };
      case "t3_pending_request":
        if (args.action === "read")
          return {
            requestId: "question",
            questions: [{ id: "q", header: "Scope", question: "Which files?", options: [] }],
          };
        if (args.action === "respond") {
          state.answered = true;
          return { sequence: 2 };
        }
        break;
      case "t3_thread_send":
        state.activeRunId = "next";
        return { ...thread, runId: state.activeRunId, status: "running", delivery: "started" };
    }
    return null;
  }

  const server = createServer((request, response) => {
    const json = (body: unknown, code = 200) =>
      response.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    void text(request).then((body) => {
      const path = new URL(request.url ?? "/", origin).pathname;
      switch (path) {
        case "/.well-known/oauth-protected-resource":
        case "/.well-known/oauth-protected-resource/mcp":
          return json({
            resource: endpoint,
            authorization_servers: [origin],
            scopes_supported: scopes,
          });
        case "/.well-known/oauth-authorization-server":
          return json({
            issuer: origin,
            authorization_endpoint: origin + "/oauth/mcp/authorize",
            registration_endpoint:
              (state.hostile ? "http://127.0.0.1:1" : origin) + "/oauth/mcp/register",
            token_endpoint: origin + "/oauth/mcp/token",
            response_types_supported: ["code"],
            grant_types_supported: ["authorization_code"],
            code_challenge_methods_supported: ["S256"],
            token_endpoint_auth_methods_supported: ["none"],
            scopes_supported: scopes,
            authorization_response_iss_parameter_supported: true,
          });
        case "/oauth/mcp/register":
          return json(
            { ...(JSON.parse(body) as Record<string, unknown>), client_id: "fctry-test" },
            201,
          );
        case "/oauth/mcp/token":
          tokens.push(new URLSearchParams(body));
          return json({
            access_token: secret,
            token_type: "Bearer",
            expires_in: state.grantLifetime,
            scope: state.scope,
          });
        case "/oauth/mcp/revoke":
          revoked.push(new URLSearchParams(body));
          return json({});
        case "/mcp": {
          if (request.method !== "POST") return json({}, 405);
          headers.push({
            authorized: request.headers.authorization === "Bearer " + secret,
            mode: request.headers["t3-mode-limit"] as string | undefined,
          });
          if (state.rejected) return json({ message: secret }, 401);
          const rpc = JSON.parse(body) as {
            id?: number;
            method: string;
            params: { name: string; arguments: Record<string, unknown>; protocolVersion: string };
          };
          if (rpc.id === undefined) return response.writeHead(202).end();
          const reply = (result: unknown) => json({ jsonrpc: "2.0", id: rpc.id, result });
          if (rpc.method === "initialize")
            return reply({
              protocolVersion: rpc.params.protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: "T3 Code", version: "0.1.18" },
            });
          const data = answer(rpc.params.name, rpc.params.arguments);
          if (rpc.params.name === "orchestrator_capabilities" && state.holdCatalog) return;
          return reply(
            data
              ? { content: [], structuredContent: data }
              : { isError: true, content: [{ type: "text", text: secret }] },
          );
        }
        default:
          return json({}, 404);
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const location = server.address();
  if (!location || typeof location === "string") throw new Error("Missing test address");
  const origin = `http://127.0.0.1:${String(location.port)}`;
  const endpoint = origin + "/mcp";
  return {
    origin,
    endpoint,
    state,
    tokens,
    revoked,
    headers,
    calls,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

let f: Fixture;
let remote: Awaited<ReturnType<typeof testServer>>;
let engine: Engine;
let file: string;
function savedConnection(): unknown {
  const contents = JSON.parse(readFileSync(file, "utf8")) as { secrets: { connection: string } };
  return JSON.parse(contents.secrets.connection) as unknown;
}

async function call<N extends CommandName>(
  name: N,
  input: unknown = {},
): Promise<CommandOutput<N>> {
  const result = await engine.invoke(name, input, "ui");
  await settled(engine);
  return result as CommandOutput<N>;
}

async function startLogin() {
  const { url } = await call("t3.connect", { endpoint: remote.endpoint });
  const auth = new URL(url);
  const fields = auth.searchParams;
  expect(auth.origin).toBe(remote.origin);
  expect(fields.get("scope")?.split(" ")).toContain("orchestration:operate");
  expect(fields.get("code_challenge_method")).toBe("S256");
  const callback = new URL(fields.get("redirect_uri") ?? "");
  callback.searchParams.set("state", fields.get("state") ?? "");
  callback.searchParams.set("iss", remote.origin);
  callback.searchParams.set("code", "one-time");
  return { callback, fields };
}

async function login() {
  const { callback } = await startLogin();
  expect((await fetch(callback)).status).toBe(200);
}

async function restart() {
  await engine.close();
  engine = await createEngine({ home: f.home, corePluginDir: CORE_PLUGIN_DIR, modules });
}

beforeEach(async () => {
  f = await fixture(modules);
  engine = f.engine;
  file = join(f.home, "secrets", "t3.json");
  remote = await testServer(f.repo);
  await call("project.add", { path: f.repo });
  expect(engine.store.plugins.get("t3")).toMatchObject({ enabled: false, approved: false });
  expect(await f.call("plugin.approve", { id: "t3" })).toMatchObject({ state: "enabled" });
});
afterEach(async () => {
  vi.useRealTimers();
  await engine.close();
  remote.close();
  rmSync(f.root, { recursive: true, force: true });
});

describe("T3 Code sign-in", () => {
  it("only migrates the original login on activation and retains it if the SDK cannot save", async () => {
    const plugin = { id: "t3" };
    const legacy = join(f.home, "secrets", "t3.connection.json");
    const grant = {
      endpoint: remote.endpoint,
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      token: secret,
    };
    await call("plugin.disable", plugin);
    mkdirSync(join(f.home, "secrets"), { recursive: true, mode: 0o700 });
    writeFileSync(legacy, JSON.stringify(grant), { mode: 0o600 });
    await restart();
    expect(existsSync(file)).toBe(false);
    expect(existsSync(legacy)).toBe(true);

    // Fail the write after reading the legacy file. It must survive and be migrated on retry.
    const storage = hostOf(engine).stateOf("t3");
    const save = vi.spyOn(storage, "setSecret").mockImplementationOnce(() => {
      throw new Error("Read-only profile");
    });
    await call("plugin.enable", plugin);
    expect(save).toHaveBeenCalledOnce();
    save.mockRestore();
    expect((await call("t3.status")).status).toBe("error");
    expect(readFileSync(legacy, "utf8")).toBe(JSON.stringify(grant));
    expect(existsSync(file)).toBe(false);
    await call("plugin.reload", plugin);
    expect((await call("t3.status")).status).toBe("connected");
    expect(existsSync(legacy)).toBe(false);
    expect(savedConnection()).toEqual(grant);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect((await call("t3.check")).matched).toEqual(["demo"]);
    expect(remote.tokens).toHaveLength(0);
    expect(remote.revoked).toHaveLength(0);

    // A stale pre-plugin file must never replace a newer login or revive on disconnect.
    writeFileSync(legacy, JSON.stringify({ ...grant, token: "stale" }), { mode: 0o600 });
    await restart();
    await call("t3.disconnect");
    expect(remote.revoked[0]?.get("token")).toBe(secret);
    expect(existsSync(file)).toBe(false);
    expect(existsSync(legacy)).toBe(false);
    await restart();
    expect((await call("t3.status")).status).toBe("disconnected");
  });

  it("cancels a project check on unload even during the optional catalog request", async () => {
    await login();
    remote.state.holdCatalog = true;
    const checking = expect(call("t3.check")).rejects.toMatchObject({ code: "conflict" });
    await vi.waitFor(
      () => {
        expect(remote.calls.some((c) => c.name === "orchestrator_capabilities")).toBe(true);
      },
      { timeout: 5000 },
    );
    await call("plugin.disable", { id: "t3" });
    await checking;
    expect(remote.revoked).toHaveLength(0);
  });

  it("cancels the callback and suspends the saved connection and role while disabled", async () => {
    const plugin = { id: "t3" };
    const assignment = { kind: "t3", modelSelection: role };
    await call("settings.set", { agents: { "core/build": { runtime: { worker: assignment } } } });
    await call("task.create", { project: "demo", kind: "build", title: "Test", spec: SPEC });
    await login();
    const { callback } = await startLogin();
    expect(await call("plugin.disable", plugin)).toMatchObject({ state: "disabled" });
    await expect(fetch(callback)).rejects.toThrow();
    await restart();
    for (const command of ["t3.status", "t3.connect", "t3.check", "t3.disconnect"] as const) {
      await expect(
        call(command, command === "t3.connect" ? { endpoint: remote.endpoint } : {}),
      ).rejects.toMatchObject({
        code: "conflict",
        message: "Enable the T3 Code plugin in Plugins.",
      });
    }
    await expect(call("agent.start", { id })).rejects.toMatchObject({ code: "conflict" });
    expect((await call("task.get", { id })).worktree_path).toBeNull();
    expect((await call("settings.agents")).defaults["core/build"]?.runtime?.worker).toEqual(
      assignment,
    );
    expect(remote.tokens).toHaveLength(1);
    expect(remote.revoked).toHaveLength(0);
    expect(remote.headers).toHaveLength(0);
    expect(existsSync(file)).toBe(true);
    expect(await call("plugin.enable", plugin)).toMatchObject({ state: "enabled" });
    expect((await call("t3.status")).status).toBe("connected");
    expect((await call("t3.check")).matched).toEqual(["demo"]);
    expect(remote.calls.some((c) => c.name === "t3_thread_launch")).toBe(false);
    await call("plugin.remove", plugin);
    expect(existsSync(file)).toBe(false);
    expect(remote.revoked).toHaveLength(0);
  });

  it("uses only local endpoints and rejects unexpected discovery targets", async () => {
    expect(localEndpoint("http://localhost:3723/mcp/")).toBe("http://localhost:3723/mcp");
    expect(localEndpoint("https://[::1]/mcp")).toBe("https://[::1]/mcp");
    for (const endpoint of [
      "https://example.com/mcp",
      "file:///tmp/mcp",
      "https://u@localhost/mcp",
      "http://localhost/mcp?token=unsafe",
      "http://127.0.0.1/",
      "http://[::1]/mcp#x",
    ]) {
      expect(() => localEndpoint(endpoint)).toThrow("local T3 Code");
    }
    remote.state.hostile = true;
    await expect(call("t3.connect", { endpoint: remote.endpoint })).rejects.toMatchObject({
      code: "conflict",
    });
    expect(remote.tokens).toHaveLength(0);
    expect(existsSync(file)).toBe(false);
  });

  it("checks state and PKCE, saves only a private grant, and revokes it on disconnect", async () => {
    const { callback, fields } = await startLogin();
    const wrong = new URL(callback);
    wrong.searchParams.set("state", "foreign");
    expect((await fetch(wrong)).status).toBe(400);
    expect((await call("t3.status")).status).toBe("pending");
    expect(remote.tokens).toHaveLength(0);
    expect((await fetch(callback)).status).toBe(200);
    expect(remote.tokens).toHaveLength(1);
    expect(
      createHash("sha256")
        .update(remote.tokens[0]?.get("code_verifier") ?? "")
        .digest("base64url"),
    ).toBe(fields.get("code_challenge"));
    await expect(fetch(callback)).rejects.toThrow();
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(Object.keys(savedConnection() as object).sort()).toEqual([
      "endpoint",
      "expiresAt",
      "token",
    ]);
    await restart();
    const info = await call("t3.status");
    expect(info.status).toBe("connected");
    expect(JSON.stringify(info)).not.toContain(secret);
    const check = await call("t3.check");
    expect(check).toEqual({
      matched: ["demo"],
      missing: [],
      needsModel: ["demo"],
      providers: [{ id: "local", name: "Provider", models: [{ id: "fixture", name: "Test" }] }],
    });
    expect(remote.headers.length).toBeGreaterThan(0);
    expect(
      remote.headers.every(
        (header) => header.authorized && header.mode === "approval-required/default",
      ),
    ).toBe(true);
    expect(remote.calls.map((c) => c.name)).toEqual([
      "t3_project_list",
      "orchestrator_capabilities",
    ]);
    expect((await call("t3.disconnect")).status).toBe("disconnected");
    expect(remote.revoked[0]?.get("token")).toBe(secret);
    expect(existsSync(file)).toBe(false);
  });

  it("rejects the wrong issuer, read-only grants and non-human access", async () => {
    const { callback } = await startLogin();
    callback.searchParams.set("iss", "https://another.example");
    expect((await fetch(callback)).status).toBe(400);
    expect(remote.tokens).toHaveLength(0);
    remote.state.scope = "orchestration:read";
    const read = await startLogin();
    expect((await fetch(read.callback)).status).toBe(400);
    const status = await call("t3.status");
    expect(status.status).toBe("error");
    expect(status.message).toMatch(/Supervised/);
    await vi.waitFor(() => {
      expect(remote.revoked).toHaveLength(1);
    });
    expect(existsSync(file)).toBe(false);
    for (const name of ["t3.check", "t3.connect", "t3.status", "t3.disconnect"]) {
      await expect(
        engine.invoke(name, name === "t3.connect" ? { endpoint: remote.endpoint } : {}, "agent"),
      ).rejects.toMatchObject({ code: "forbidden_actor" });
    }
  });

  it("cancels a pending login without losing existing access and closes the listener on shutdown", async () => {
    await login();
    const first = await startLogin();
    expect((await call("t3.disconnect")).status).toBe("connected");
    await expect(fetch(first.callback)).rejects.toThrow();
    const second = await startLogin();
    await restart();
    await expect(fetch(second.callback)).rejects.toThrow();
    expect((await call("t3.status")).status).toBe("connected");
  });

  it("expires without sending stale credentials and hides server error bodies", async () => {
    await login();
    remote.state.catalog = false;
    expect((await call("t3.check")).providers).toEqual([]);
    remote.state.rejected = true;
    await expect(call("t3.check")).rejects.toThrow(/Supervised/);
    const info = await call("t3.status");
    expect(info.status).toBe("error");
    expect(JSON.stringify(info)).not.toContain(secret);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 7200000 });
    await restart();
    expect((await call("t3.status")).status).toBe("expired");
    const count = remote.headers.length;
    await expect(call("t3.check")).rejects.toThrow(/expired/i);
    expect(remote.headers).toHaveLength(count);
  });
});

describe("T3 Code through the agent manager", () => {
  it("drops pending input if approval changes and reconnects only the saved thread after reapproval", async () => {
    await call("settings.set", {
      agents: { "core/build": { runtime: { worker: { kind: "t3", modelSelection: role } } } },
    });
    await call("task.create", { project: "demo", kind: "build", title: "Test", spec: SPEC });
    await login();
    const run = await call("agent.start", { id });
    const target = { id, runId: run.id };
    const blocked = () =>
      vi.waitFor(
        async () => {
          const { run } = await call("agent.inspect", target);
          expect(run.state).toBe("blocked");
          expect(run.t3?.question?.requestId).toBe("question");
        },
        { timeout: 10000 },
      );
    await blocked();
    // Simulate an out-of-date approval in this fixture, leaving the shared source tree alone.
    engine.store.meta.set(pluginApprovedShaKey("t3"), '{"files":{}}');
    expect(await call("plugin.get", { id: "t3" })).toMatchObject({ state: "needs_approval" });
    const suspended = (await call("agent.inspect", target)).run;
    expect(suspended.state).toBe("unknown");
    expect(suspended.t3?.question).toBeUndefined();
    const reply = { ...target, requestId: "question", answers: { q: "Source files" } };
    await expect(call("agent.answer", reply)).rejects.toMatchObject({ code: "conflict" });
    expect(remote.state.answered).toBe(false);
    await call("plugin.approve", { id: "t3" });
    await blocked();
    await call("agent.answer", reply);
    expect(remote.state.answered).toBe(true);
    expect(remote.calls.filter((call) => call.name === "t3_thread_launch")).toHaveLength(1);
    expect(remote.calls.some((call) => call.name === "t3_thread_interrupt")).toBe(false);
  });

  it("releases an unreachable run only by exact id, without sending an interrupt", async () => {
    await call("settings.set", {
      agents: { "core/build": { runtime: { worker: { kind: "t3", modelSelection: role } } } },
    });
    await call("task.create", { project: "demo", kind: "build", title: "Test", spec: SPEC });
    await login();
    const run = await call("agent.start", { id });
    const target = { id, runId: run.id };
    await expect(call("agent.detach", target)).rejects.toMatchObject({ code: "conflict" });
    remote.state.rejected = true;
    await restart();
    await vi.waitFor(async () => {
      expect((await call("t3.status")).status).toBe("error");
    });
    expect((await call("agent.inspect", target)).run.state).toBe("unknown");
    await expect(engine.invoke("agent.detach", target, "agent")).rejects.toMatchObject({
      code: "forbidden_actor",
    });
    await expect(call("agent.detach", { id })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(call("agent.detach", { ...target, runId: "old" })).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(call("t3.disconnect")).rejects.toThrow("Stop the open");
    const detached = await call("agent.detach", target);
    expect(detached.state).toBe("stopped");
    expect(detached.error).toContain("may still be running");
    expect((await call("t3.disconnect")).status).toBe("disconnected");
    expect(remote.calls.some((c) => c.name === "t3_thread_interrupt")).toBe(false);
  });

  it("reconnects the original worktree and question, answers once and resumes only that thread", async () => {
    await call("settings.set", {
      agents: { "core/build": { runtime: { worker: { kind: "t3", modelSelection: role } } } },
    });
    await call("task.create", { project: "demo", kind: "build", title: "Test", spec: SPEC });
    await expect(call("agent.start", { id })).rejects.toMatchObject({
      code: "conflict",
      message: "Connect T3 Code in Settings → Agents.",
    });
    expect((await call("task.get", { id })).worktree_path).toBeNull();
    await login();
    const run = await call("agent.start", { id, steering: "Keep the public API." });
    expect(run).toMatchObject({
      runtime: "t3",
      model: "fixture",
      externalSessionId: "thread",
      t3: { endpoint: remote.endpoint, threadId: "thread", runId: "turn" },
    });
    expect(remote.state.workspace).toBe(run.cwd);
    expect(run.cwd).not.toBe(f.repo);
    const args = remote.calls.find((c) => c.name === "t3_thread_launch")?.args;
    expect(args).toMatchObject({
      workspaceStrategy: { type: "existing_worktree", worktreePath: run.cwd },
      runtimeMode: "approval-required",
      modelSelection: role,
    });
    expect(args?.message).toContain("Keep the public API.");
    expect(args?.message).toContain(`FCTRY_HOME='${f.home}' FCTRY_ACTOR=agent FCTRY_TASK=${id}`);
    expect(args?.message).toContain(run.cwd);
    const target = { id, runId: run.id };
    const waitFor = async (state: string) =>
      vi.waitFor(
        async () => {
          expect((await call("agent.inspect", target)).run.state).toBe(state);
        },
        { timeout: 5000, interval: 20 },
      );
    await waitFor("blocked");
    expect((await call("task.get", { id })).attention?.reason).toContain("Which files?");
    await expect(call("t3.disconnect")).rejects.toThrow("Stop the open");
    for (const command of ["plugin.disable", "plugin.remove", "plugin.reload"] as const) {
      await expect(call(command, { id: "t3" })).rejects.toMatchObject({ code: "conflict" });
    }
    expect((await call("t3.status")).status).toBe("connected");
    await restart();
    await waitFor("blocked");
    expect(remote.calls.filter((c) => c.name === "t3_thread_launch")).toHaveLength(1);
    expect(
      remote.calls.some((c) => c.name === "t3_thread_send" || c.name === "t3_thread_interrupt"),
    ).toBe(false);
    const reply = { ...target, requestId: "question", answers: { q: "Source files" } };
    await expect(engine.invoke("agent.answer", reply, "agent")).rejects.toMatchObject({
      code: "forbidden_actor",
    });
    await expect(call("agent.answer", { ...reply, requestId: "gone" })).rejects.toMatchObject({
      code: "conflict",
    });
    expect((await call("agent.inspect", target)).run.t3?.modelSelection).toEqual(role);
    remote.state.model = "other";
    await expect(call("agent.answer", reply)).rejects.toThrow("model changed");
    remote.state.model = role.model;
    await call("agent.answer", reply);
    await expect(call("agent.answer", reply)).rejects.toMatchObject({ code: "conflict" });
    await waitFor("idle");
    const view = await call("agent.inspect", target);
    expect(JSON.stringify(view)).not.toContain(secret);
    expect(view.logs.filter((l) => l.kind === "prompt")).toHaveLength(1);
    expect(view.logs.filter((l) => l.kind === "message").map((l) => l.text)).toEqual(["Done."]);
    expect(
      remote.calls.filter((c) => c.name === "t3_pending_request" && c.args.action === "respond"),
    ).toHaveLength(1);
    await call("agent.stop", target);
    await call("settings.set", {
      agents: {
        "core/build": {
          runtime: { worker: { kind: "t3", modelSelection: { ...role, model: "different" } } },
        },
      },
    });
    await expect(call("agent.resume", target)).rejects.toThrow("Cannot resume the original");
    await call("settings.set", {
      agents: { "core/build": { runtime: { worker: { kind: "t3", modelSelection: role } } } },
    });
    const next = await call("agent.resume", target);
    expect(next?.t3).toMatchObject({ threadId: "thread", runId: "next" });
    expect(remote.calls.filter((c) => c.name === "t3_thread_launch")).toHaveLength(1);
    expect(remote.calls.filter((c) => c.name === "t3_thread_send")).toHaveLength(1);
    await expect(call("agent.answer", reply)).rejects.toMatchObject({ code: "conflict" });
  });
});
