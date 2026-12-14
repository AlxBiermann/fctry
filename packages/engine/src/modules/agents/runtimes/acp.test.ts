import { afterEach, describe, expect, it } from "vitest";
import { acpRuntime } from "./acp.ts";
import { alive, harness, sentFor } from "./fixtures/harness.ts";
import type { Harness } from "./fixtures/harness.ts";
import type { RuntimeStart } from "../runtime.ts";

let current: Harness | null = null;
afterEach(async () => {
  await current?.cleanup();
  current = null;
});

function acp(flags = "", overrides: Partial<RuntimeStart> = {}): Harness {
  current = harness(acpRuntime, "fake-acp.mjs", flags, overrides);
  return current;
}

const idle = (h: Harness, count = 1) =>
  h.waitFor(`idle #${String(count)}`, () => h.states().filter((s) => s === "idle").length >= count);

describe("acpRuntime", () => {
  it("applies configuration frames following the session response in the same write", async () => {
    const h = acp("immediate-config");
    await h.start();
    await idle(h);
    expect(h.events.filter((event) => event.type === "model").map((event) => event.model)).toEqual([
      "initial",
      "selected",
    ]);
  });

  it("opens a session with the fctry MCP server and streams public text by line", async () => {
    const h = acp();
    const handle = await h.start();
    expect(handle.sessionId).toBe("sess-new");
    expect(handle.capabilities).toEqual({
      resume: false,
      streaming: true,
      steering: false,
      followUp: true,
      approvals: true,
      terminalAttach: false,
      interrupt: true,
      stop: true,
    });
    await idle(h);

    const received = h.received();
    const init = received.find((r) => r.method === "initialize");
    expect(init?.params).toEqual({
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    expect(received.find((r) => r.method === "session/new")?.params).toEqual({
      cwd: h.dir,
      mcpServers: [
        {
          name: "fctry",
          command: expect.stringMatching(/(^|\/)fctry$/) as unknown,
          args: ["mcp"],
          env: [
            { name: "FCTRY_HOME", value: h.input.home },
            { name: "FCTRY_ACTOR", value: "agent" },
          ],
        },
      ],
    });

    expect(h.states()).toEqual(["working", "idle"]);
    expect(h.logs()).toEqual(["Hello", "world", "Read README.md", "Read README.md failed", "done"]);
    expect(h.logs("tool")).toEqual(["Read README.md", "Read README.md failed"]);
    expect(JSON.stringify(h.events)).not.toMatch(/secret thought|not mine/);

    // The run's session takes the next prompt too.
    await handle.prompt("again");
    await idle(h, 2);
    expect(h.logs("message")).toContain("echo: again");
    expect(h.received().filter((r) => r.method === "session/prompt")).toMatchObject([
      { params: { sessionId: "sess-new", prompt: [{ type: "text", text: "hello" }] } },
      { params: { sessionId: "sess-new", prompt: [{ type: "text", text: "again" }] } },
    ]);
  });

  it("starts the agent with the agent marker, home and task, without a shell", async () => {
    const h = acp();
    await h.start();
    expect(h.env()).toEqual({ FCTRY_ACTOR: "agent", FCTRY_HOME: h.input.home, FCTRY_TASK: "B-7" });
  });

  it("returns once the first prompt is sent and refuses a second one while working", async () => {
    const h = acp("", { prompt: "wait" });
    const handle = await h.start();
    expect(h.states()).toEqual(["working"]);
    await expect(handle.prompt("more")).rejects.toThrow(/still working/);

    await handle.interrupt();
    expect(h.states()).toEqual(["working", "idle"]);
    expect(h.logs("status")).toEqual(["The turn was interrupted"]);
    expect(h.received().some((r) => r.method === "session/cancel")).toBe(true);
  });

  it("queues in order without releasing the slot between ACP turns", async () => {
    const h = acp("", { prompt: "permission" });
    const handle = await h.start();
    await h.waitFor("the permission", () => h.states().includes("blocked"));
    await handle.followUp?.("first");
    await handle.followUp?.("second");
    expect(h.received().filter((r) => r.method === "session/prompt")).toHaveLength(1);
    await handle.respond?.("permission-1", "allow");
    await idle(h);
    expect(h.logs("message").slice(-2)).toEqual(["echo: first", "echo: second"]);
    expect(h.states().filter((state) => state === "idle")).toEqual(["idle"]);
  });

  it("discards follow-ups after an interrupt, a refusal or a change of owner", async () => {
    let owner = true;
    const h = acp("", { prompt: "wait", canFollowUp: () => owner });
    const handle = await h.start();
    await handle.followUp?.("not after interrupt");
    await handle.interrupt();
    await idle(h);
    await handle.prompt("permission");
    await h.waitFor("the permission", () => h.states().at(-1) === "blocked");
    await handle.followUp?.("refuse");
    await handle.followUp?.("not after refusal");
    await handle.respond?.("permission-1", "allow");
    await idle(h, 2);
    await handle.prompt("permission");
    await h.waitFor("the next permission", () => h.states().at(-1) === "blocked");
    await handle.followUp?.("not after handoff");
    owner = false;
    await handle.respond?.("permission-2", "reject");
    await idle(h, 3);
    const prompts = h.received().filter((r) => r.method === "session/prompt");
    expect(prompts).toHaveLength(4);
    expect(JSON.stringify(prompts)).not.toContain("not after");
    expect(h.logs("status").filter((line) => line.startsWith("Dropped"))).toHaveLength(3);
  });

  it("answers a permission request only with an offered option", async () => {
    const h = acp("", { prompt: "permission" });
    const handle = await h.start();
    await h.waitFor("the permission", () => h.events.some((e) => e.type === "permission"));
    expect(h.events.find((e) => e.type === "permission")).toEqual({
      type: "permission",
      permission: {
        requestId: "permission-1",
        title: "Run rm -rf build",
        options: [
          { id: "allow", name: "Allow", kind: "allow_once" },
          { id: "reject", name: "Reject", kind: "reject_once" },
        ],
      },
    });
    expect(h.states()).toEqual(["working", "blocked"]);

    await expect(handle.respond?.("permission-1", "allow_always")).rejects.toThrow(/not an option/);
    await expect(handle.respond?.("p1", "allow")).rejects.toThrow(/No open permission/);

    await handle.respond?.("permission-1", "allow");
    await idle(h);
    expect(sentFor(h.received(), "p1")).toEqual([
      { jsonrpc: "2.0", id: "p1", result: { outcome: { outcome: "selected", optionId: "allow" } } },
    ]);
    expect(h.events.filter((e) => e.type === "resolved")).toEqual([
      { type: "resolved", requestId: "permission-1" },
    ]);
    expect(h.states()).toEqual(["working", "blocked", "working", "idle"]);
    await expect(handle.respond?.("permission-1", "allow")).rejects.toThrow(/No open permission/);
  });

  it("cancels an open permission request when the turn is interrupted", async () => {
    const h = acp("", { prompt: "permission" });
    const handle = await h.start();
    await h.waitFor("the permission", () => h.events.some((e) => e.type === "permission"));
    await handle.interrupt();

    const received = h.received();
    const answer = received.findIndex((r) => r.id === "p1");
    const cancel = received.findIndex((r) => r.method === "session/cancel");
    expect(received[answer]).toMatchObject({ result: { outcome: { outcome: "cancelled" } } });
    expect(answer).toBeLessThan(cancel);
    expect(h.events.filter((e) => e.type === "resolved")).toHaveLength(1);
    expect(h.states().at(-1)).toBe("idle");
  });

  it("declines a permission request it cannot show and refuses client methods it lacks", async () => {
    const h = acp("", { prompt: "bad-permission" });
    const handle = await h.start();
    await idle(h);
    expect(sentFor(h.received(), 7)).toEqual([
      { jsonrpc: "2.0", id: 7, result: { outcome: { outcome: "cancelled" } } },
    ]);
    expect(h.events.some((e) => e.type === "permission")).toBe(false);
    expect(h.logs("status")).toEqual(["Declined a permission request fctry could not read"]);

    await handle.prompt("fs");
    await idle(h, 2);
    expect(sentFor(h.received(), 99)).toMatchObject([{ error: { code: -32601 } }]);
    expect(h.logs("message")).toContain("fs error -32601");
  });

  it("declines a permission request with a blank or repeated option id", async () => {
    const h = acp("", { prompt: "blank-option" });
    await h.start();
    await idle(h);
    expect(h.events.some((e) => e.type === "permission")).toBe(false);
    for (const id of [8, 9]) {
      expect(sentFor(h.received(), id)).toEqual([
        { jsonrpc: "2.0", id, result: { outcome: { outcome: "cancelled" } } },
      ]);
    }
    expect(h.logs("status")).toEqual([
      "Declined a permission request fctry could not read",
      "Declined a permission request fctry could not read",
    ]);
    expect(h.states()).toEqual(["working", "idle"]);
  });

  it("skips malformed lines, accepts CRLF and keeps going", async () => {
    const h = acp("crlf", { prompt: "garbage" });
    await h.start();
    await idle(h);
    expect(h.logs("error")).toEqual([
      "node wrote a line that is not an ACP message; it was ignored",
    ]);
    expect(h.logs("message")).toEqual(["after garbage"]);
  });

  it("fails closed on a bare acknowledgement instead of accepting another prompt", async () => {
    const h = acp("", { prompt: "ack-only" });
    const handle = await h.start();
    await h.waitFor("an invalid v1 completion", () => h.events.some((e) => e.type === "exit"));
    expect(h.events.at(-1)).toMatchObject({
      type: "exit",
      error: expect.stringContaining("stopReason") as unknown,
    });
    expect(h.states()).toEqual(["working"]);
    await expect(handle.prompt("next")).rejects.toThrow(/no longer running/);
  });

  it("ignores text and declines permissions after a completed turn", async () => {
    const h = acp("", { prompt: "late" });
    const handle = await h.start();
    await idle(h);
    await h.waitFor("decline", () => sentFor(h.received(), "late").length === 1);
    expect(sentFor(h.received(), "late")[0]).toMatchObject({
      result: { outcome: { outcome: "cancelled" } },
    });
    await handle.prompt("next");
    await idle(h, 2);
    expect(h.logs("message")).toEqual(["echo: next"]);
    expect(h.events.some((event) => event.type === "permission")).toBe(false);
  });

  it("bounds the queue and discards all pending messages on cancellation", async () => {
    const h = acp("", { prompt: "wait" });
    const handle = await h.start();
    for (let i = 0; i < 16; i++) await handle.followUp?.(String(i));
    await expect(handle.followUp?.("overflow")).rejects.toThrow(/queue is full/);
    await handle.interrupt();
    await idle(h);
    await handle.prompt("new");
    await idle(h, 2);
    expect(h.received().filter((r) => r.method === "session/prompt")).toHaveLength(2);
  });

  it("reports a failed turn and a refusal as logs, then idles", async () => {
    const h = acp("", { prompt: "fail" });
    const handle = await h.start();
    await idle(h);
    expect(h.logs("error")).toEqual(["Internal error: quota exceeded"]);
    await handle.prompt("refuse");
    await idle(h, 2);
    expect(h.logs("status")).toEqual(["The turn ended: the agent refused to continue"]);
  });

  it("emits exit with the stderr tail when the agent dies", async () => {
    const h = acp("");
    const handle = await h.start();
    await idle(h);
    await handle.prompt("crash");
    await h.waitFor("exit", () => h.events.some((e) => e.type === "exit"));
    expect(h.events.at(-1)).toEqual({
      type: "exit",
      error: "node exited with code 3: boom: model unavailable",
    });
    expect(h.states()).toEqual(["working", "idle", "working"]);
    await expect(handle.prompt("again")).rejects.toThrow(/no longer running/);
  });

  it("resumes a session when the agent can, without replaying it", async () => {
    const h = acp("resume,load", { sessionId: "sess-old" });
    const handle = await h.start();
    expect(handle.sessionId).toBe("sess-old");
    expect(handle.capabilities.resume).toBe(true);
    const methods = h.received().map((r) => r.method);
    expect(methods).toContain("session/resume");
    expect(methods).not.toContain("session/load");
    expect(methods).not.toContain("session/new");
    const resumed = h.received().find((r) => r.method === "session/resume")?.params;
    expect(resumed).toMatchObject({
      sessionId: "sess-old",
      cwd: h.dir,
      mcpServers: [{ name: "fctry" }],
    });
    await idle(h);
    expect(h.logs("message")).toEqual(["Hello", "world", "done"]);
  });

  it("loads a session when only load is offered, and does not log its replayed history", async () => {
    const h = acp("load", { sessionId: "sess-old" });
    const handle = await h.start();
    expect(handle.sessionId).toBe("sess-old");
    await idle(h);
    expect(h.received().map((r) => r.method)).toContain("session/load");
    expect(JSON.stringify(h.events)).not.toMatch(/old history|old prompt/);
    expect(h.logs("message")).toEqual(["Hello", "world", "done"]);
  });

  it("starts a new session when the earlier one cannot be reopened", async () => {
    const failed = acp("load", { sessionId: "missing" });
    const handle = await failed.start();
    expect(handle.sessionId).toBe("sess-new");
    expect(failed.logs("status")).toEqual([
      "Could not reopen the earlier session (Resource not found); starting a new one",
    ]);
    await failed.cleanup();

    const unable = acp("", { sessionId: "sess-old" });
    const fresh = await unable.start();
    expect(fresh.sessionId).toBe("sess-new");
    expect(fresh.capabilities.resume).toBe(false);
    expect(unable.received().map((r) => r.method)).not.toContain("session/load");
    expect(unable.logs("status")).toEqual(["node cannot reopen sessions; starting a new one"]);
  });

  it("fails the start and ends the child on an unsupported version or a missing login", async () => {
    const version = acp("v2");
    await expect(version.start()).rejects.toThrow(/speaks ACP version 2; fctry supports version 1/);
    expect(alive(version.pid())).toBe(false);
    await version.cleanup();

    const login = acp("auth");
    await expect(login.start()).rejects.toThrow(
      /needs you to log in first: Authentication required/,
    );
    expect(alive(login.pid())).toBe(false);
  });

  it("cancels the start on abort and ends the child", async () => {
    const h = acp("hang-init");
    const starting = h.start();
    await h.waitFor("the agent", () => h.pid() !== null);
    h.controller.abort(new Error("cancelled by test"));
    await expect(starting).rejects.toThrow("cancelled by test");
    expect(alive(h.pid())).toBe(false);
    expect(h.events).toEqual([]);
  });

  it("fails the start when the program is missing", async () => {
    const h = acp("", { command: ["fctry-no-such-acp-agent"] });
    await expect(h.start()).rejects.toThrow(/fctry-no-such-acp-agent was not found/);
  });

  it("stops a working agent: cancels the turn, ends the process, emits nothing after", async () => {
    const h = acp("", { prompt: "wait" });
    const handle = await h.start();
    const before = h.events.length;
    await handle.stop();
    expect(h.received().some((r) => r.method === "session/cancel")).toBe(true);
    expect(alive(h.pid())).toBe(false);
    // Its stdout is drained before stop() resolves: nothing can still arrive.
    expect(h.events.length).toBe(before);
    await expect(handle.prompt("again")).rejects.toThrow(/no longer running/);
  });

  it("stops an agent that no longer reads its stdin, even with the cancel stuck in the pipe", async () => {
    const h = acp("", { prompt: "deaf" });
    const handle = await h.start();
    // Every answer to its requests was written before this line arrived: the pipe is full.
    await h.waitFor("the flood", () => h.logs("message").includes("flooded"));
    const begun = Date.now();
    await handle.stop();
    expect(Date.now() - begun).toBeLessThan(8_000);
    expect(alive(h.pid())).toBe(false);
    expect(h.events.some((e) => e.type === "exit")).toBe(false);
  });

  it("kills an agent that ignores EOF and SIGTERM within a bounded time", async () => {
    const h = acp("stubborn");
    const handle = await h.start();
    await idle(h);
    const begun = Date.now();
    await handle.stop();
    expect(Date.now() - begun).toBeLessThan(8_000);
    expect(alive(h.pid())).toBe(false);
    expect(h.events.some((e) => e.type === "exit")).toBe(false);
  });
});
