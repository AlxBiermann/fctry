import { afterEach, describe, expect, it } from "vitest";
import type { AgentHandle, RuntimeEvent, RuntimeStart } from "../runtime.ts";
import { alive, harness, sentFor } from "./fixtures/harness.ts";
import type { Harness } from "./fixtures/harness.ts";
import { piRuntime } from "./pi.ts";

let current: Harness | null = null;
afterEach(async () => {
  await current?.cleanup();
  current = null;
});

function pi(flags = "", overrides: Partial<RuntimeStart> = {}): Harness {
  current = harness(piRuntime, "fake-pi.mjs", flags, overrides);
  return current;
}

const idle = (h: Harness, count = 1) =>
  h.waitFor(`idle #${String(count)}`, () => h.states().filter((s) => s === "idle").length >= count);

/** Calls `react` with each event as it is emitted, the way the manager's Execution receives it. */
function onEvent(h: Harness, react: (event: RuntimeEvent) => void) {
  const push = h.events.push.bind(h.events);
  h.events.push = (...events) => {
    const length = push(...events);
    for (const event of events) react(event);
    return length;
  };
}

describe("piRuntime", () => {
  it("streams public text, tools and retries, and keeps the session for the next prompt", async () => {
    const h = pi();
    const handle = await h.start();
    expect(handle.sessionId).toBe("/sessions/pi-1.jsonl");
    expect(handle.capabilities).toEqual({
      resume: true,
      streaming: true,
      steering: true,
      followUp: true,
      approvals: true,
      terminalAttach: false,
      interrupt: true,
      stop: true,
    });
    expect(h.env()).toEqual({ FCTRY_ACTOR: "agent", FCTRY_HOME: h.input.home, FCTRY_TASK: "B-7" });
    await idle(h);

    expect(h.states()).toEqual(["working", "idle"]);
    // U+2028 is inside a JSON string, not a record boundary.
    expect(h.logs()).toEqual([
      "Hi\u2028there",
      "second line",
      "bash ls -la",
      "bash ls -la failed",
      "Retrying (1/3) after: 529 overloaded",
    ]);
    expect(JSON.stringify(h.events)).not.toContain("secret");

    await handle.prompt("again");
    await idle(h, 2);
    expect(h.logs("message")).toContain("echo: again");
    expect(h.received().map((r) => r.type)).toEqual(["get_state", "prompt", "prompt"]);
  });

  it("cannot resume a Pi without a session file", async () => {
    const h = pi("no-session");
    const handle = await h.start();
    expect(handle.sessionId).toBeNull();
    expect(handle.capabilities.resume).toBe(false);
  });

  it("reopens an earlier session file, or says why it started fresh", async () => {
    const resumed = pi("", { sessionId: "/sessions/old.jsonl" });
    const handle = await resumed.start();
    expect(resumed.received()[0]).toMatchObject({
      type: "switch_session",
      sessionPath: "/sessions/old.jsonl",
    });
    expect(handle.sessionId).toBe("/sessions/old.jsonl");
    // Reopening is decided during start, so its status would already be here.
    expect(resumed.logs("status").filter((text) => text.includes("reopen"))).toEqual([]);
    await resumed.cleanup();

    const missing = pi("", { sessionId: "missing" });
    expect((await missing.start()).sessionId).toBe("/sessions/pi-1.jsonl");
    expect(missing.logs("status")[0]).toBe(
      "Could not reopen the earlier session (Session not found); starting a new one",
    );
    await missing.cleanup();

    const vetoed = pi("", { sessionId: "veto" });
    await vetoed.start();
    expect(vetoed.logs("status")[0]).toBe(
      "An extension kept Pi from reopening the earlier session; continuing in a new one",
    );
  });

  it("stays idle after a run that settled before its prompt was answered", async () => {
    const h = pi("", { prompt: "fast" });
    await h.start();
    // start() returns after the prompt's answer, which came after the run settled.
    expect(h.states()).toEqual(["working", "idle"]);
    expect(h.logs("message")).toEqual(["quick"]);
  });

  it("reports idle for a prompt Pi handled itself, first or later", async () => {
    const h = pi("", { prompt: "handled" });
    const handle = await h.start();
    // The answer to the prompt is the only sign: no run starts, so no agent_settled follows.
    expect(h.states()).toEqual(["idle"]);

    await handle.prompt("hello");
    await idle(h, 2);
    await handle.prompt("handled");
    expect(h.states()).toEqual(["idle", "working", "idle", "idle"]);
    // Idle again: the next prompt is taken.
    await handle.prompt("again");
    await idle(h, 4);
    expect(h.logs("message")).toContain("echo: again");
  });

  it("keeps a run an extension command started, and reports its settling once", async () => {
    const started = pi("", { prompt: "handled-run" });
    await started.start();
    expect(started.states()).toEqual(["working"]);
    await idle(started);
    expect(started.states()).toEqual(["working", "idle"]);
    expect(started.logs("message")).toEqual(["from the command"]);
    await started.cleanup();

    const settled = pi("", { prompt: "handled-settled" });
    await settled.start();
    expect(settled.states()).toEqual(["working", "idle"]);
  });

  it("stays blocked on a dialog of a handled prompt until it is answered or interrupted", async () => {
    const answered = pi("", { prompt: "handled-dialog" });
    const handle = await answered.start();
    expect(answered.states()).toEqual(["blocked"]);
    await handle.respond?.("permission-1", "yes");
    expect(answered.states()).toEqual(["blocked", "idle"]);
    await answered.waitFor("the answer", () => sentFor(answered.received(), "d5").length > 0);
    expect(sentFor(answered.received(), "d5")).toEqual([
      { type: "extension_ui_response", id: "d5", confirmed: true },
    ]);
    await answered.cleanup();

    const interrupted = pi("", { prompt: "handled-dialog" });
    const other = await interrupted.start();
    await other.interrupt();
    expect(interrupted.states()).toEqual(["blocked", "idle"]);
    expect(interrupted.events.filter((e) => e.type === "resolved")).toEqual([
      { type: "resolved", requestId: "permission-1" },
    ]);
    // Nothing ran, so there was nothing to abort.
    expect(interrupted.received().map((r) => r.type)).not.toContain("abort");
  });

  it("declines dialogs with a blank id instead of asking a person", async () => {
    const h = pi("", { prompt: "blank-dialog" });
    await h.start();
    await idle(h);
    expect(h.events.some((e) => e.type === "permission")).toBe(false);
    expect(sentFor(h.received(), "  ")).toEqual([
      { type: "extension_ui_response", id: "  ", cancelled: true },
    ]);
    expect(sentFor(h.received(), "")).toEqual([
      { type: "extension_ui_response", id: "", cancelled: true },
    ]);
    expect(h.logs("status")).toEqual([
      "Declined a dialog fctry could not read",
      "Declined a dialog fctry could not read",
    ]);
    expect(h.states()).toEqual(["working", "idle"]);
  });

  it("takes an answer to a dialog the first prompt waits on before Pi answers that prompt", async () => {
    const responders: NonNullable<AgentHandle["respond"]>[] = [];
    const before: string[][] = [];
    const h: Harness = pi("", {
      prompt: "command-dialog",
      onResponder: (answer) => {
        responders.push(answer);
      },
      beforePrompt: () => {
        before.push(h.received().map((r) => r.type as string));
      },
    });
    let started = false;
    const starting = h.start().finally(() => {
      started = true;
    });
    await h.waitFor("the permission", () => h.events.some((e) => e.type === "permission"));
    // Pi has not answered the prompt, so there is no handle to answer through yet.
    expect(started).toBe(false);
    expect(h.states()).toEqual(["blocked"]);
    expect(before).toEqual([["get_state"]]);
    expect(responders).toHaveLength(1);
    await expect(responders[0]?.("permission-1", "maybe")).rejects.toThrow(/not an option/);

    await responders[0]?.("permission-1", "yes");
    const handle = await starting;
    expect(sentFor(h.received(), "d6")).toEqual([
      { type: "extension_ui_response", id: "d6", confirmed: true },
    ]);
    expect(h.events.filter((e) => e.type === "resolved")).toEqual([
      { type: "resolved", requestId: "permission-1" },
    ]);
    expect(h.states()).toEqual(["blocked", "working", "idle"]);
    expect(h.logs("message")).toEqual(["trusted true"]);
    // Idle: the next prompt is taken.
    await handle.prompt("again");
    await idle(h, 2);
    expect(h.logs("message")).toContain("echo: again");
  });

  it("sends no first prompt once the start went stale", async () => {
    const h = pi("", {
      beforePrompt: () => {
        throw new Error("Task B-7 changed during launch.");
      },
    });
    await expect(h.start()).rejects.toThrow("Task B-7 changed during launch.");
    expect(h.received().map((r) => r.type)).toEqual(["get_state"]);
    expect(alive(h.pid())).toBe(false);
  });

  it("fails the start and ends Pi when the first prompt is rejected", async () => {
    const h = pi("", { prompt: "reject" });
    await expect(h.start()).rejects.toThrow("No model configured");
    expect(alive(h.pid())).toBe(false);
  });

  it("steers and follows up while working, and an interrupt drops the queue and aborts", async () => {
    const h = pi("", { prompt: "wait" });
    const handle = await h.start();
    await h.waitFor("working", () => h.states().includes("working"));
    await expect(handle.prompt("now")).rejects.toThrow(/still working/);
    await handle.steer?.("left instead");
    await handle.followUp?.("then summarize");

    await handle.interrupt();
    const commands = h.received().map((r) => r.type);
    expect(commands.slice(-4)).toEqual(["steer", "follow_up", "clear_queue", "abort"]);
    expect(h.received().find((r) => r.type === "steer")).toMatchObject({ message: "left instead" });
    expect(h.logs("status")).toEqual(["Dropped 2 queued message(s)", "The turn was interrupted"]);
    expect(h.states()).toEqual(["working", "idle"]);
  });

  it("turns a steer while idle into a prompt that cannot collide with a run", async () => {
    const h = pi();
    const handle = await h.start();
    await idle(h);
    await handle.steer?.("go on");
    await idle(h, 2);
    expect(h.received().at(-1)).toMatchObject({
      type: "prompt",
      message: "go on",
      streamingBehavior: "steer",
    });
    expect(h.logs("message")).toContain("echo: go on");
  });

  it("asks a person to choose for a select dialog and answers only with an offered option", async () => {
    const h = pi("", { prompt: "dialog" });
    const handle = await h.start();
    await h.waitFor("the permission", () => h.events.some((e) => e.type === "permission"));
    expect(h.events.find((e) => e.type === "permission")).toEqual({
      type: "permission",
      permission: {
        requestId: "permission-1",
        title: "Allow dangerous command?",
        options: [
          { id: "0", name: "Allow", kind: "select" },
          { id: "1", name: "Block", kind: "select" },
        ],
      },
    });
    expect(h.states()).toEqual(["working", "blocked"]);

    await expect(handle.respond?.("permission-1", "Block")).rejects.toThrow(/not an option/);

    await handle.respond?.("permission-1", "1");
    await idle(h);
    expect(sentFor(h.received(), "d1")).toEqual([
      { type: "extension_ui_response", id: "d1", value: "Block" },
    ]);
    expect(h.states()).toEqual(["working", "blocked", "working", "idle"]);
    expect(h.events.filter((e) => e.type === "resolved")).toEqual([
      { type: "resolved", requestId: "permission-1" },
    ]);
  });

  it("asks a person to confirm a confirm dialog", async () => {
    const h = pi("", { prompt: "confirm" });
    const handle = await h.start();
    await h.waitFor("the permission", () => h.events.some((e) => e.type === "permission"));
    expect(h.events.find((e) => e.type === "permission")).toMatchObject({
      permission: {
        requestId: "permission-1",
        title: "Clear session?: All messages will be lost.",
        options: [{ id: "yes" }, { id: "no" }],
      },
    });
    await handle.respond?.("permission-1", "no");
    await idle(h);
    expect(sentFor(h.received(), "d2")).toEqual([
      { type: "extension_ui_response", id: "d2", confirmed: false },
    ]);
  });

  it("does not apply an old answer when Pi reuses the same dialog id", async () => {
    const h = pi("", { prompt: "handled-dialog" });
    const handle = await h.start();
    await handle.respond?.("permission-1", "no");
    await handle.prompt("handled-dialog");
    await expect(handle.respond?.("permission-1", "yes")).rejects.toThrow(/No open permission/);
    expect(h.states().at(-1)).toBe("blocked");
    await handle.respond?.("permission-2", "no");
    await h.waitFor("both answers", () => sentFor(h.received(), "d5").length === 2);
    expect(sentFor(h.received(), "d5")).toMatchObject([{ confirmed: false }, { confirmed: false }]);
  });

  it("cancels a dialog that asks for text and logs notifications", async () => {
    const h = pi("", { prompt: "input" });
    await h.start();
    await idle(h);
    expect(sentFor(h.received(), "d3")).toEqual([
      { type: "extension_ui_response", id: "d3", cancelled: true },
    ]);
    expect(h.events.some((e) => e.type === "permission")).toBe(false);
    expect(h.logs("status")).toEqual([
      'Pi asked for text ("Your name"); fctry cannot answer it, so it was cancelled',
      "Heads up",
    ]);
    expect(JSON.stringify(h.events)).not.toContain("ignored");
  });

  it("drops a dialog Pi timed out itself", async () => {
    const h = pi("", { prompt: "timeout" });
    const handle = await h.start();
    await idle(h);
    expect(h.events.filter((e) => e.type === "resolved")).toEqual([
      { type: "resolved", requestId: "permission-1" },
    ]);
    expect(h.logs("status")).toContain('"Quick?" timed out without an answer');
    await expect(handle.respond?.("permission-1", "0")).rejects.toThrow(/No open permission/);
  });

  it("cancels an open dialog on interrupt", async () => {
    const h = pi("", { prompt: "dialog" });
    const handle = await h.start();
    await h.waitFor("the permission", () => h.events.some((e) => e.type === "permission"));
    await handle.interrupt();
    expect(sentFor(h.received(), "d1")).toEqual([
      { type: "extension_ui_response", id: "d1", cancelled: true },
    ]);
    expect(h.events.filter((e) => e.type === "resolved")).toHaveLength(1);
    await idle(h);
    // Declining the dialog settled the run before Pi answered clear_queue: nothing left to abort.
    expect(h.received().map((r) => r.type)).not.toContain("abort");
    expect(h.states()).toEqual(["working", "blocked", "idle"]);
  });

  it("leaves the turn started on the idle of a declined dialog running", async () => {
    const h = pi("", { prompt: "dialog" });
    const handle = await h.start();
    await h.waitFor("the permission", () => h.states().at(-1) === "blocked");
    const next: Promise<void>[] = [];
    onEvent(h, (event) => {
      // A pausing Execution prompts for the handover on the first idle after its interrupt.
      if (event.type === "state" && event.state === "idle" && next.length === 0) {
        next.push(handle.prompt("wait"));
      }
    });

    await handle.interrupt();
    await Promise.all(next);
    expect(next).toHaveLength(1);
    expect(h.received().map((r) => r.type)).toEqual([
      "get_state",
      "prompt",
      "extension_ui_response",
      "clear_queue",
      "prompt",
    ]);
    expect(h.states()).toEqual(["working", "blocked", "idle", "working"]);
    expect(h.logs("status")).not.toContain("The turn was interrupted");

    // It is still the running turn, and an interrupt of its own ends it.
    await handle.interrupt();
    expect(h.received().at(-1)).toMatchObject({ type: "abort" });
    expect(h.states()).toEqual(["working", "blocked", "idle", "working", "idle"]);
    expect(h.logs("status")).toContain("The turn was interrupted");
  });

  it("skips malformed lines and reports provider errors", async () => {
    const h = pi("", { prompt: "garbage" });
    const handle = await h.start();
    await idle(h);
    expect(h.logs("error")).toEqual([
      "node wrote a line that is not a Pi RPC record; it was ignored",
    ]);
    expect(h.logs("message")).toEqual(["still here"]);

    await handle.prompt("error");
    await idle(h, 2);
    expect(h.logs("error").at(-1)).toBe("401 Unauthorized");
  });

  it("emits exit with the stderr tail when Pi dies", async () => {
    const h = pi("", { prompt: "crash" });
    const handle = await h.start();
    await h.waitFor("exit", () => h.events.some((e) => e.type === "exit"));
    expect(h.events.at(-1)).toEqual({
      type: "exit",
      error: "node exited with code 5: pi crashed: out of memory",
    });
    await expect(handle.steer?.("hello?")).rejects.toThrow(/no longer running/);
  });

  it("cancels the start on abort and ends Pi", async () => {
    const h = pi("mute");
    const starting = h.start();
    await h.waitFor("Pi", () => h.received().length > 0);
    h.controller.abort(new Error("cancelled by test"));
    await expect(starting).rejects.toThrow("cancelled by test");
    expect(alive(h.pid())).toBe(false);
    expect(h.events).toEqual([]);
  });

  it("stops a working Pi: aborts the run, ends the process, emits nothing after", async () => {
    const h = pi("", { prompt: "wait" });
    const handle = await h.start();
    const before = h.events.length;
    await handle.stop();
    expect(h.received().at(-1)).toMatchObject({ type: "abort" });
    expect(alive(h.pid())).toBe(false);
    // Its stdout is drained before stop() resolves: nothing can still arrive.
    expect(h.events.length).toBe(before);
  });

  it("kills a Pi that ignores EOF and SIGTERM within a bounded time", async () => {
    const h = pi("stubborn");
    const handle = await h.start();
    await idle(h);
    const begun = Date.now();
    await handle.stop();
    expect(Date.now() - begun).toBeLessThan(8_000);
    expect(alive(h.pid())).toBe(false);
  });
});
