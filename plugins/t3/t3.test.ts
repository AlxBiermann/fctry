import { realpathSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { T3Question, T3Run } from "@fctry/core";
import type { AgentHandle, RuntimeEvent, RuntimeStart } from "@fctry/core";
import type { T3Client } from "./client.ts";
import { listT3Projects, threadLink, type Thread, type ThreadPage } from "./t3-protocol.ts";
import { t3Runtime, type T3RuntimeOptions } from "./t3.ts";

const root = realpathSync.native(dirname(import.meta.dirname));
const cwd = realpathSync.native(import.meta.dirname);
const projectId = "project-1";
const threadId = "mcp:launch:3";
const link = "https://app.t3.codes/threads/local/mcp%3Alaunch%3A3";
const binding = { projectId, threadId, runId: "turn-1", link };
const selection = { instanceId: "codex", model: "test-model" };
const saved = { id: projectId, workspaceRoot: root };
const question: T3Question = {
  id: "target",
  header: "Target",
  question: "Which export?",
  options: [{ label: "CSV", value: "csv", description: "Use a spreadsheet." }],
  allowCustomAnswer: false,
};
const reply = (position: number, text: string, extra?: Partial<ThreadPage["items"][number]>) => ({
  itemId: String(position),
  position,
  type: "assistant_message",
  text,
  runId: binding.runId,
  status: "completed",
  ...extra,
});
type Args = Record<string, unknown>;

/** No server, credentials or provider. The fake deliberately ignores cancellation. */
class FakeT3 implements T3Client {
  calls: { name: string; args: Args }[] = [];
  close = vi.fn(() => Promise.resolve());
  override?: (name: string, args: Args) => unknown;
  questions = new Map<string, T3Question[]>();
  thread: Thread = {
    threadId,
    projectId,
    link,
    status: "running",
    activeRunId: binding.runId,
    latestRunId: binding.runId,
    runCount: 1,
    runtimeMode: "approval-required",
    providerInstanceId: selection.instanceId,
    model: selection.model,
    worktreePath: cwd,
    pendingRequestCount: 0,
  };
  items: ThreadPage["items"] = [];
  run = 1;
  end(status: Thread["status"] = "completed") {
    this.thread.status = status;
    this.thread.activeRunId = null;
    this.thread.pendingRequestCount = 0;
  }
  sent(name: string) {
    return this.calls.filter((record) => record.name === name).map((record) => record.args);
  }
  page(): ThreadPage {
    return {
      thread: { ...this.thread },
      items: [...this.items],
      recentRuns: [],
      hasMore: false,
      nextPosition: this.items.at(-1)?.position ?? null,
    };
  }
  call(name: string, args: Args): Promise<unknown> {
    this.calls.push({ name, args });
    const result = this.override?.(name, args);
    if (result !== undefined) return Promise.resolve(result);
    switch (name) {
      case "t3_project_list":
        return Promise.resolve({ projects: [saved], nextCursor: null });
      case "t3_thread_launch":
        return Promise.resolve({ ...binding, status: "starting", modelSelection: selection });
      case "t3_thread_read":
        return Promise.resolve(this.page());
      case "t3_thread_send": {
        const steer = args.mode === "steer";
        const runId = steer ? this.thread.activeRunId : `turn-${String(++this.run)}`;
        this.thread.activeRunId = this.thread.latestRunId = runId;
        this.thread.status = "running";
        return Promise.resolve({
          threadId,
          runId,
          status: "running",
          messageId: "message",
          delivery: steer ? "steered" : "started",
        });
      }
      case "t3_pending_request": {
        if (args.action === "list")
          return Promise.resolve({ requestIds: [...this.questions.keys()] });
        const requestId = String(args.requestId);
        if (args.action === "read")
          return Promise.resolve({ requestId, questions: this.questions.get(requestId) });
        this.questions.delete(requestId);
        this.thread.pendingRequestCount--;
        return Promise.resolve({ sequence: 3 });
      }
      case "t3_thread_interrupt":
        this.end("interrupted");
        return Promise.resolve({ threadId, runId: args.runId, status: "interrupt_requested" });
      case "t3_thread_wait":
        return Promise.resolve({
          threadId,
          runId: args.runId,
          status: this.thread.status,
          timedOut: false,
        });
      default:
        return Promise.reject(new Error("Unexpected T3 call " + name));
    }
  }
}

let client: FakeT3;
let events: RuntimeEvent[];
let handle: AgentHandle | undefined;
let abort: AbortController;
beforeEach(() => {
  vi.useFakeTimers();
  client = new FakeT3();
  events = [];
  abort = new AbortController();
});
afterEach(async () => {
  await handle?.disconnect?.();
  handle = undefined;
  const timers = vi.getTimerCount();
  vi.useRealTimers();
  expect(timers).toBe(0);
});

async function start(input: Partial<RuntimeStart> = {}, options: Partial<T3RuntimeOptions> = {}) {
  const runtime = t3Runtime({ client, repoPath: root, pollMs: 100, ...options });
  handle = await runtime.start(
    {
      cwd,
      signal: abort.signal,
      name: "t3:B-4:worker",
      home: "/unused",
      command: ["t3"],
      prompt: "Follow fctry and check the CSV format",
      taskId: "B-4",
      label: "B-4 CSV export",
      ...input,
    },
    (event) => events.push(event),
  );
  return handle;
}

function states() {
  return events.flatMap((e) => (e.type === "state" ? [e.state] : []));
}
function latest(): T3Run | undefined {
  return events.findLast((e) => e.type === "t3")?.value;
}
function messages() {
  return events.flatMap((e) => (e.type === "log" && e.kind === "message" ? [e.text] : []));
}
async function tick(ms = 100) {
  await vi.advanceTimersByTimeAsync(ms);
}

describe("T3 Code project and thread binding", () => {
  it("uses the registered project and the prepared checkout under supervision", async () => {
    const beforePrompt = vi.fn(() => {
      expect(client.calls.map((c) => c.name)).toEqual(["t3_project_list"]);
    });
    const agent = await start({ beforePrompt }, { modelSelection: selection });
    expect(agent.sessionId).toBe(threadId);
    expect(beforePrompt).toHaveBeenCalledOnce();
    const launches = client.sent("t3_thread_launch");
    const clientRequestId = launches[0]?.clientRequestId;
    expect(clientRequestId).toBeTypeOf("string");
    expect(launches).toEqual([
      {
        clientRequestId,
        projectId,
        modelSelection: selection,
        workspaceStrategy: { type: "existing_worktree", worktreePath: cwd },
        runtimeMode: "approval-required",
        interactionMode: "default",
        title: "B-4 CSV export",
        message: "Follow fctry and check the CSV format",
      },
    ]);
    expect(latest()).toEqual(binding);
    expect(agent.capabilities.approvals).toBe(false);
    expect(agent.capabilities.resume).toBe(true);
    expect(states()).toEqual(["working"]);
  });

  it("pins root and paginates without using archived or deleted projects", async () => {
    client.override = (name, args) => {
      if (name !== "t3_project_list") return;
      return args.cursor === 0
        ? {
            projects: [
              { ...saved, id: "archived", archivedAt: "yesterday" },
              { ...saved, id: "deleted", deletedAt: "yesterday" },
            ],
            nextCursor: 2,
          }
        : { projects: [saved, saved], nextCursor: null };
    };
    expect(await listT3Projects(client)).toEqual([saved]);
    client.thread.worktreePath = null;
    await start({ cwd: root });
    expect(client.sent("t3_thread_launch")[0]?.workspaceStrategy).toEqual({ type: "root" });
    expect(client.sent("t3_project_list").map((args) => args.cursor)).toEqual([0, 2, 0, 2]);
  });

  it("reports a missing model before recording or submitting the initial prompt", async () => {
    const beforePrompt = vi.fn();
    const project = { ...saved, defaultModelSelection: null };
    client.override = (name) =>
      name === "t3_project_list" ? { projects: [project], nextCursor: null } : undefined;
    expect(await listT3Projects(client)).toEqual([project]);
    await expect(start({ beforePrompt })).rejects.toMatchObject({
      code: "conflict",
      message:
        "Choose a provider and model for this role in Settings → Agents or set a project default in T3 Code.",
    });
    expect(beforePrompt).not.toHaveBeenCalled();
    expect(client.sent("t3_thread_launch")).toHaveLength(0);
    expect(client.close).toHaveBeenCalledOnce();
  });

  it.each(["default", "explicit", "resume", "recover"])(
    "accepts a model from %s",
    async (source) => {
      const project = { ...saved, defaultModelSelection: source === "default" ? selection : null };
      client.override = (name) =>
        name === "t3_project_list" ? { projects: [project], nextCursor: null } : undefined;
      expect(await listT3Projects(client)).toEqual([project]);
      if (source === "resume") client.end();
      await start(source === "resume" ? { sessionId: threadId } : {}, {
        ...(source === "explicit" && { modelSelection: selection }),
        ...(source === "recover" && { recover: binding }),
      });
      await tick(0);
      expect(client.sent("t3_thread_launch")).toHaveLength(
        ["resume", "recover"].includes(source) ? 0 : 1,
      );
      expect(client.sent("t3_thread_send")).toHaveLength(source === "resume" ? 1 : 0);
      expect(states().at(-1)).toBe("working");
    },
  );

  it("refuses ambiguous projects and preflight ownership changes without starting an agent", async () => {
    client.override = () => ({ projects: [saved, { ...saved, id: "second" }], nextCursor: null });
    await expect(start()).rejects.toThrow("single active project");
    expect(client.close).toHaveBeenCalledOnce();
    client = new FakeT3();
    await expect(
      start({
        beforePrompt: () => {
          throw new Error("stage changed");
        },
      }),
    ).rejects.toThrow("stage changed");
    expect(client.sent("t3_thread_launch")).toHaveLength(0);
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("looks up a lost launch by its exact request id without repeating the mutation", async () => {
    client.override = (name) => {
      if (name === "t3_thread_launch") return Promise.reject(new Error("reply lost"));
      if (name === "t3_thread_list") return { threads: [client.thread] };
    };
    await start();
    expect(client.sent("t3_thread_list")).toEqual([
      {
        projectId,
        clientRequestId: client.sent("t3_thread_launch")[0]?.clientRequestId,
      },
    ]);
    expect(client.sent("t3_thread_launch")).toHaveLength(1);
    expect(latest()).toEqual(binding);
  });

  it("does not interpret an empty list after a lost reply as permission to relaunch", async () => {
    client.override = (name) => {
      if (name === "t3_thread_launch") return Promise.reject(new Error("reply lost"));
      if (name === "t3_thread_list") return { threads: [] };
    };
    await expect(start()).rejects.toThrow("did not confirm");
    expect(client.sent("t3_thread_launch")).toHaveLength(1);
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("does not claim a later turn on the same thread after losing a launch response", async () => {
    client.thread.latestRunId = client.thread.activeRunId = "manual";
    client.thread.runCount = 2;
    client.override = (name) => {
      if (name === "t3_thread_launch") return Promise.reject(new Error("reply lost"));
      if (name === "t3_thread_list") return { threads: [client.thread] };
    };
    await expect(start()).rejects.toMatchObject({ code: "conflict" });
    expect(latest()).toBeUndefined();
    expect(client.sent("t3_thread_launch")).toHaveLength(1);
    expect(client.sent("t3_thread_interrupt")).toHaveLength(0);
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("resumes only a verified idle thread and skips its old messages", async () => {
    client.end();
    client.items.push(reply(18, "old"));
    await start({ sessionId: threadId }, { modelSelection: selection });
    expect(client.sent("t3_thread_launch")).toHaveLength(0);
    expect(client.sent("t3_thread_send")).toMatchObject([{ threadId, mode: "queue" }]);
    expect(latest()).toMatchObject({ runId: "turn-2", afterPosition: 18 });
    await tick(0);
    expect(client.sent("t3_thread_read").at(-1)?.afterPosition).toBe(18);
    expect(messages()).toEqual([]);
  });

  it.each([
    { worktreePath: root },
    { projectId: "other" },
    { runtimeMode: "full-access" },
    { movedTo: { threadId: "elsewhere" } },
    { delegatedFrom: { threadId: "elsewhere" } },
    { parentThreadId: "another-role" },
    { readOnly: true },
    { archived: true },
    { activeRunId: "someone-else" },
    { model: "changed" },
  ])("rejects an unsafe resume %o", async (changes) => {
    client.end();
    Object.assign(client.thread, changes);
    await expect(start({ sessionId: threadId }, { modelSelection: selection })).rejects.toThrow();
    expect(client.sent("t3_thread_send")).toHaveLength(0);
    expect(client.sent("t3_thread_launch")).toHaveLength(0);
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("accepts only safe links to the bound thread", () => {
    expect(threadLink(link, threadId)).toBe(link);
    const local = "http://127.0.0.1:3773/local/" + threadId;
    expect(threadLink(local, threadId)).toBe(local);
    for (const unsafe of [
      link + "?prompt=test",
      link + "#secret",
      link + "-other",
      link.replace("app.", "external."),
      link.replace("app.", "credentials@app."),
      link.replace("https:", "http:"),
      "javascript:alert(1)",
    ])
      expect(threadLink(unsafe, threadId)).toBeUndefined();
  });
});

describe("T3 Code observation and control", () => {
  it("deduplicates streaming text, ignores prompts, other runs and inherited activity", async () => {
    await start();
    client.items.push(
      reply(0, "secret", { type: "user_message" }),
      reply(1, "secret", { type: "reasoning" }),
      reply(2, "secret", { visibility: "inherited" }),
      reply(3, "secret", { runId: "other" }),
      reply(4, "secret", { sourceThreadId: "other" }),
      reply(5, "secret", { createdBy: "system" }),
      reply(6, "secret", { senderThreadId: "other" }),
      reply(7, "Hel", { status: "running", createdBy: "agent" }),
    );
    await tick(0);
    expect(latest()?.afterPosition).toBe(6);
    await tick();
    client.items[7] = reply(7, "Hello!");
    client.end();
    await tick(200);
    expect(states()).toEqual(["working", "idle"]);
    expect(messages()).toEqual(["Hel", "lo!"]);
    expect(latest()?.afterPosition).toBe(7);
    expect(JSON.stringify(events)).not.toContain("secret");
  });

  it("follows nextPosition and textOffset before reporting idle", async () => {
    await start();
    client.end();
    client.override = (name, args) => {
      if (name !== "t3_thread_read") return;
      if (args.itemId) return { ...client.page(), items: [reply(2, " world")] };
      return args.afterPosition === -1
        ? {
            ...client.page(),
            items: [reply(2, "Hello", { textTruncated: true, nextTextOffset: 5 })],
            hasMore: true,
            nextPosition: 2,
          }
        : { ...client.page(), items: [reply(3, "!")], nextPosition: 3 };
    };
    await tick();
    expect(client.sent("t3_thread_read")[1]).toMatchObject({ itemId: "2", textOffset: 5 });
    expect(messages()).toEqual(["Hello world", "!"]);
    expect(latest()?.afterPosition).toBe(3);
    expect(states()).toEqual(["working", "idle"]);
  });

  it("reconnects at an old cursor without duplicating output after a failed continuation", async () => {
    await start({}, { recover: { ...binding, afterPosition: 10 } });
    client.end();
    let first = true;
    client.override = (name, args) => {
      if (name !== "t3_thread_read") return;
      if (args.itemId) {
        if (first) {
          first = false;
          return Promise.reject(new Error("network error"));
        }
        return { ...client.page(), items: [reply(82, "ext")] };
      }
      if (args.afterPosition === 10)
        return {
          ...client.page(),
          items: [reply(50, "first"), reply(82, "n", { textTruncated: true, nextTextOffset: 1 })],
          hasMore: true,
          nextPosition: 82,
        };
      return { ...client.page(), items: [reply(108, "done")], nextPosition: 108 };
    };
    await tick(0);
    expect(latest()?.afterPosition).toBe(10);
    await tick(210);
    expect(messages()).toEqual(["first", "next", "done"]);
    expect(latest()?.afterPosition).toBe(108);
    expect(states().at(-1)).toBe("idle");
    expect(client.sent("t3_thread_send")).toHaveLength(0);
  });

  it("does not spin on an invalid nextPosition or leak a continuation of another role", async () => {
    await start();
    client.override = (name) =>
      name === "t3_thread_read" ? { ...client.page(), hasMore: true } : undefined;
    await tick(0);
    expect(states().at(-1)).toBe("unknown");
    expect(client.sent("t3_thread_read")).toHaveLength(1);
    client.items.push(reply(4, "first", { textTruncated: true, nextTextOffset: 5 }));
    client.override = (name, args) =>
      name === "t3_thread_read" && args.itemId
        ? { ...client.page(), items: [reply(4, "secret", { type: "user_message" })] }
        : undefined;
    await tick();
    expect(messages()).toEqual(["first"]);
    expect(JSON.stringify(events)).not.toContain("secret");
  });

  it("recovers by reading only and detaches without interrupting the remote turn", async () => {
    const beforePrompt = vi.fn();
    const agent = await start({ beforePrompt }, { recover: { ...binding, afterPosition: 12 } });
    client.items.push(reply(12, "already seen"), reply(13, "new"));
    await tick(0);
    expect(beforePrompt).not.toHaveBeenCalled();
    expect(messages()).toEqual(["new"]);
    expect(states()).toEqual(["unknown", "working"]);
    await agent.disconnect?.();
    await tick(500);
    expect(client.calls.map((c) => c.name)).toEqual(["t3_project_list", "t3_thread_read"]);
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("keeps questions distinct from approvals and preserves exact provider answers", async () => {
    const agent = await start();
    client.questions.set("ask", [
      question,
      { ...question, id: "notes", options: [], allowCustomAnswer: true },
      { ...question, id: "extra", multiSelect: true },
    ]);
    client.thread.pendingRequestCount = 2;
    client.thread.status = "waiting";
    await tick(0);
    expect(states()).toEqual(["working", "blocked"]);
    expect(latest()?.approval).toBe(true);
    expect(latest()?.question?.requestId).toBe("ask");
    expect("respond" in agent).toBe(false);
    const answers = { target: "csv", notes: "Only headers", extra: ["csv"] };
    await expect(agent.answer?.("ask", { ...answers, target: "CSV" })).rejects.toThrow(
      "valid answer",
    );
    await expect(agent.answer?.("ask", { ...answers, extra: "csv" })).rejects.toThrow(
      "valid answer",
    );
    await expect(agent.answer?.("old", answers)).rejects.toThrow("no longer available");
    await agent.answer?.("ask", answers);
    expect(client.sent("t3_pending_request").filter((args) => args.action === "respond")).toEqual([
      { action: "respond", threadId, requestId: "ask", answers },
    ]);
    expect(client.sent("t3_thread_send")).toHaveLength(0);
    expect(latest()?.question).toBeUndefined();
    expect(states().at(-1)).toBe("blocked");
    client.thread.pendingRequestCount = 0;
    client.thread.status = "running";
    await tick();
    expect(states().at(-1)).toBe("working");
    expect(latest()?.approval).toBe(false);
  });

  it("reports an offline recovery once and leaves permission-only requests in T3", async () => {
    client.override = () => Promise.reject(new Error("secret"));
    const agent = await start({}, { recover: binding });
    await tick(300);
    expect(states()).toEqual(["unknown"]);
    expect(events.filter((event) => event.type === "log" && event.kind === "error")).toHaveLength(
      1,
    );
    expect(JSON.stringify(events)).not.toContain("secret");
    client.override = () => undefined;
    client.thread.pendingRequestCount = 1;
    client.thread.status = "waiting";
    await tick();
    expect(states().at(-1)).toBe("blocked");
    expect(latest()?.approval).toBe(true);
    expect(latest()?.question).toBeUndefined();
    await expect(agent.answer?.("permission", {})).rejects.toThrow("no longer available");
    expect(client.sent("t3_pending_request").map((p) => p.action)).toEqual(["list"]);
    expect(client.sent("t3_thread_launch")).toHaveLength(0);
    expect(client.sent("t3_thread_send")).toHaveLength(0);
  });

  it("cannot answer a question already resolved in T3", async () => {
    const agent = await start();
    client.thread.pendingRequestCount = 1;
    client.thread.pendingQuestionRequestIds = ["ask"];
    client.questions.set("ask", [question]);
    await tick(0);
    client.thread.pendingQuestionRequestIds = [];
    client.thread.pendingRequestCount = 0;
    await expect(agent.answer?.("ask", { target: "csv" })).rejects.toThrow("no longer available");
    expect(client.sent("t3_pending_request").map((p) => p.action)).toEqual(["read"]);
  });

  it("revalidates cached questions and never automatically retries an unconfirmed answer", async () => {
    const agent = await start(
      {},
      {
        recover: {
          ...binding,
          link: "https://example.com/secret",
          approval: true,
          question: { requestId: "ask", questions: [{ ...question, question: "secret" }] },
        },
      },
    );
    expect(latest()?.question).toBeUndefined();
    expect(latest()?.link).toBeUndefined();
    client.thread.pendingQuestionRequestIds = ["ask"];
    client.thread.pendingRequestCount = 1;
    client.questions.set("ask", [question]);
    await tick(0);
    expect(latest()?.question?.questions).toEqual([question]);
    client.override = (name, args) => {
      if (name === "t3_pending_request" && args.action === "respond") {
        client.thread.pendingRequestCount = 0;
        return Promise.reject(new Error("secret"));
      }
    };
    await expect(agent.answer?.("ask", { target: "csv" })).rejects.toThrow("did not confirm");
    expect(states().at(-1)).toBe("unknown");
    expect(latest()?.question).toBeUndefined();
    await tick(200);
    expect(states().at(-1)).toBe("working");
    expect(client.sent("t3_pending_request").map((p) => p.action)).toEqual(["read", "respond"]);
    expect(JSON.stringify(events)).not.toContain("secret");
  });

  it("steers immediately, queues follow-ups locally, and starts a fresh prompt when idle", async () => {
    const agent = await start();
    await agent.steer?.("Check line endings");
    await agent.followUp?.("Recheck export");
    expect(client.sent("t3_thread_send")).toMatchObject([
      { mode: "steer", message: "Check line endings" },
    ]);
    client.end();
    await tick();
    expect(latest()?.runId).toBe("turn-2");
    expect(states()).toEqual(["working"]);
    client.end();
    await tick();
    await agent.prompt("Which fields?");
    expect(client.sent("t3_thread_send").map((args) => [args.mode, args.message])).toEqual([
      ["steer", "Check line endings"],
      ["queue", "Recheck export"],
      ["queue", "Which fields?"],
    ]);
    expect(latest()?.runId).toBe("turn-3");
  });

  it.each(["disconnect", "ownership", "interruption"])(
    "drops local follow-ups on %s",
    async (reason) => {
      let owner = true;
      const agent = await start({ canFollowUp: () => owner });
      await agent.followUp?.("never");
      if (reason === "disconnect") {
        client.override = (name) =>
          name === "t3_thread_read" ? Promise.reject(new Error("network down")) : undefined;
        await tick(0);
        expect(states().at(-1)).toBe("unknown");
        client.override = () => undefined;
      }
      if (reason === "ownership") owner = false;
      client.end(reason === "interruption" ? "cancelled" : "completed");
      await tick(300);
      expect(states().at(-1)).toBe("idle");
      expect(client.sent("t3_thread_send")).toEqual([]);
    },
  );

  it("suppresses queued and explicit messages after a configured model changes", async () => {
    const agent = await start({}, { modelSelection: selection });
    await agent.followUp?.("never");
    client.thread.providerInstanceId = "different-instance";
    await expect(agent.steer?.("also never")).rejects.toThrow("model changed");
    client.end();
    await tick(0);
    await expect(agent.prompt("never again")).rejects.toThrow("model changed");
    expect(client.sent("t3_thread_send")).toHaveLength(0);
    expect(states().at(-1)).toBe("idle");
  });

  it("drops remaining follow-ups if the first delivery cannot be confirmed", async () => {
    const agent = await start();
    await agent.followUp?.("first");
    await agent.followUp?.("never");
    client.override = (name) =>
      name === "t3_thread_send" ? Promise.reject(new Error("secret")) : undefined;
    client.end();
    await tick(0);
    expect(states().at(-1)).toBe("unknown");
    await tick(300);
    expect(client.sent("t3_thread_send").map((args) => args.message)).toEqual(["first"]);
    expect(JSON.stringify(events)).not.toContain("secret");
    expect(states().at(-1)).toBe("idle");
  });

  it("does not adopt, answer or interrupt another user's run", async () => {
    const agent = await start();
    client.thread.latestRunId = client.thread.activeRunId = "manually-started";
    await tick(0);
    expect(states().at(-1)).toBe("unknown");
    await expect(agent.steer?.("No")).rejects.toThrow("owner");
    await agent.stop();
    expect(client.sent("t3_thread_send")).toHaveLength(0);
    expect(client.sent("t3_thread_interrupt")).toHaveLength(0);
  });

  it("targets a single turn for stop, waits for confirmation and disposes resources", async () => {
    const agent = await start();
    await agent.stop();
    const interrupts = client.sent("t3_thread_interrupt");
    const clientRequestId = interrupts[0]?.clientRequestId;
    expect(clientRequestId).toBeTypeOf("string");
    expect(interrupts).toEqual([{ threadId, runId: "turn-1", clientRequestId }]);
    expect(client.sent("t3_thread_wait")).toMatchObject([{ threadId, runId: "turn-1" }]);
    expect(client.close).toHaveBeenCalledOnce();
    await expect(agent.prompt("again")).rejects.toThrow("closed");
  });

  it("interrupts only the active owned turn when a different one is queued", async () => {
    const agent = await start();
    client.thread.latestRunId = "external";
    await agent.stop();
    expect(client.sent("t3_thread_interrupt")).toMatchObject([{ threadId, runId: "turn-1" }]);
    expect(client.sent("t3_thread_interrupt")[0]).not.toHaveProperty("stop");
  });

  it("waits for delegated work but allows an idle turn with a detached dev server", async () => {
    const agent = await start();
    client.end();
    client.thread.pendingBackgroundTasks = [{ kind: "subagent", runId: "turn-1" }];
    await tick(0);
    expect(states()).toEqual(["working"]);
    await expect(agent.stop()).rejects.toThrow("Background work");
    expect(client.close).not.toHaveBeenCalled();
    expect(client.sent("t3_thread_interrupt")[0]).not.toHaveProperty("stop");
    client.thread.pendingBackgroundTasks = [{ kind: "monitor", awaited: true }];
    await tick();
    expect(states()).toEqual(["working"]);
    client.thread.pendingBackgroundTasks = [{ kind: "monitor" }, { kind: "command" }];
    await tick();
    expect(states()).toEqual(["working", "idle"]);
  });

  it.each([true, false])(
    "stays connected on uncertain interruption (timedOut=%s)",
    async (timedOut) => {
      const agent = await start();
      client.override = (name) =>
        name === "t3_thread_wait" ? { ...binding, status: "running", timedOut } : undefined;
      await expect(agent.stop()).rejects.toThrow("not confirmed");
      expect(client.close).not.toHaveBeenCalled();
      await tick(0);
      expect(states().at(-1)).toBe("idle");
    },
  );

  it("publishes the final text, reports a failed turn once, and closes the client", async () => {
    await start();
    client.items.push(reply(1, "The tests failed"));
    client.end("failed");
    await tick(300);
    expect(messages()).toEqual(["The tests failed"]);
    expect(events.filter((event) => event.type === "exit")).toHaveLength(1);
    expect(client.close).toHaveBeenCalledOnce();
    expect(client.sent("t3_thread_read")).toHaveLength(1);
  });

  it("ignores an obsolete read that arrives after a later prompt", async () => {
    const agent = await start();
    client.end();
    await tick(0);
    const old = client.page();
    const deferred = Promise.withResolvers<ThreadPage>();
    client.override = (name) => (name === "t3_thread_read" ? deferred.promise : undefined);
    await tick();
    client.override = () => undefined;
    await agent.prompt("next");
    deferred.resolve({ ...old, items: [reply(1, "stale")] });
    await tick();
    expect(messages()).toEqual([]);
    expect(states()).toEqual(["working", "idle", "working"]);
    expect(latest()?.runId).toBe("turn-2");
  });

  it("cleans up an aborted request and never publishes a late result", async () => {
    await start();
    const deferred = Promise.withResolvers<ThreadPage>();
    client.override = () => deferred.promise;
    await tick(0);
    abort.abort();
    deferred.resolve({ ...client.page(), items: [reply(2, "late")] });
    await tick(500);
    expect(messages()).toEqual([]);
    expect(client.close).toHaveBeenCalledOnce();
    expect(client.sent("t3_thread_read")).toHaveLength(1);
  });
});
