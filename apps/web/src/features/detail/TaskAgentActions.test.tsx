import type { AgentRun, TaskDetail } from "@fctry/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runFixture } from "../agents/fixtures.ts";
import { useChangeComments } from "./ChangeComments.tsx";
import { DiffView } from "./DiffView.tsx";
import { DETAIL_FIXTURES } from "./fixtures.ts";
import { TaskAgentActions } from "./TaskAgentActions.tsx";

const idle = runFixture({ id: "run/21", taskId: "B-21" });
const working: AgentRun = {
  ...idle,
  state: "working",
  runtime: "pi",
  capabilities: { ...idle.capabilities, steering: true },
};

function taskFor(run: AgentRun): TaskDetail {
  const task = DETAIL_FIXTURES.find((entry) => entry.id === "many-files")?.task;
  if (!task) throw new Error("Missing build fixture");
  return {
    ...task,
    agent: {
      label: run.harness,
      harness: run.harness,
      runId: run.id,
      run: { role: run.role, runtime: run.runtime, approval: false },
    },
  };
}

function CommentDemo({ task }: { task: TaskDetail }) {
  const { panel, onComment } = useChangeComments(task, task.title);
  return (
    <>
      {panel}
      <DiffView
        path="source.ts"
        diff={"@@ -4,1 +6,1 @@\n-secret old line\n+secret new line\n"}
        onComment={onComment}
      />
      <button
        type="button"
        onClick={() => {
          onComment({ path: "docs.md", line: "", side: "after" });
        }}
      >
        Comment on file
      </button>
    </>
  );
}

function show(
  run: AgentRun,
  task = taskFor(run),
  answer: AgentRun | string = run,
  changes = false,
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const messages: { url: string; input: unknown }[] = [];
  const fetch = vi.fn((url: string, init: RequestInit) => {
    const input: unknown = JSON.parse(init.body as string);
    if (url === "/api/rpc/agent.inspect") {
      return Promise.resolve(Response.json({ ok: true, result: { run, logs: [] } }));
    }
    messages.push({ url, input });
    const body =
      typeof answer === "string"
        ? { ok: false, error: { code: "conflict", message: answer } }
        : { ok: true, result: answer };
    return Promise.resolve(Response.json(body));
  });
  vi.stubGlobal("fetch", fetch);
  const view = (current: TaskDetail) => (
    <QueryClientProvider client={client}>
      {changes ? (
        <CommentDemo task={current} />
      ) : (
        <TaskAgentActions task={current}>Open in Agents</TaskAgentActions>
      )}
    </QueryClientProvider>
  );
  const { rerender } = render(view(task));
  return {
    client,
    messages,
    fetch,
    update: (next: TaskDetail) => {
      rerender(view(next));
    },
  };
}

async function compose() {
  fireEvent.click(await screen.findByRole("button", { name: "Message agent" }));
  const dialog = within(screen.getByRole("dialog", { name: "Message agent" }));
  fireEvent.change(dialog.getByLabelText("Message"), { target: { value: "  Save the logs.  " } });
  return dialog;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Task messages", () => {
  it("collects multiple changed lines and sends only the edited preview to the original agent", async () => {
    const { messages } = show(working, taskFor(working), working, true);
    for (const [location, comment] of [
      ["removed line 4", "Why was this deleted?"],
      ["added line 6", "Keep this short."],
    ] as const) {
      fireEvent.click(screen.getByRole("button", { name: new RegExp(location) }));
      fireEvent.change(screen.getByLabelText("Comment"), { target: { value: comment } });
      fireEvent.click(screen.getByRole("button", { name: "Add to draft" }));
    }
    expect(messages).toEqual([]);
    fireEvent.click(await screen.findByRole("button", { name: "Review message" }));
    const field = screen.getByLabelText<HTMLTextAreaElement>("Message");
    const text = field.value;
    expect(text).toContain('"source.ts", line 4 (before change)\nWhy was this deleted?');
    expect(text).toContain('"source.ts", line 6 (after change)\nKeep this short.');
    expect(text).not.toContain("secret");
    const message = text + "\nDo both in one pass.";
    fireEvent.change(field, { target: { value: message } });
    fireEvent.click(screen.getByRole("button", { name: "Queue follow-up" }));
    expect(await screen.findByText("Follow-up queued.")).toBeTruthy();
    expect(messages).toEqual([
      {
        url: "/api/rpc/agent.follow-up",
        input: { id: working.taskId, runId: working.id, message },
      },
    ]);
    expect(screen.queryByRole("region", { name: "Draft comments" })).toBeNull();
  });

  it("edits and removes draft comments and never transfers an open preview to a replacement run", async () => {
    const task = taskFor(idle);
    const { messages, update } = show(idle, task, idle, true);
    fireEvent.click(screen.getByRole("button", { name: "Comment on file" }));
    fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "Rewrite the title." } });
    fireEvent.change(screen.getByLabelText("Line (optional)"), { target: { value: "-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Add to draft" }));
    expect(screen.getByText("Use a positive line number.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Line (optional)"), { target: { value: "16" } });
    fireEvent.click(screen.getByRole("button", { name: "Add to draft" }));
    fireEvent.click(screen.getByRole("button", { name: /Edit comment on/ }));
    fireEvent.change(screen.getByLabelText("Comment"), {
      target: { value: "Clarify the heading." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
    update({ ...task, title: "other version" });
    expect(screen.getByText(/The diff or agent changed/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Review message" }));
    update(taskFor({ ...idle, id: "other" }));
    expect(screen.getByDisplayValue(/Clarify the heading/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send prompt" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    fireEvent.click(screen.getByRole("button", { name: /Remove comment on/ }));
    expect(screen.queryByRole("region", { name: "Draft comments" })).toBeNull();
    expect(messages).toEqual([]);
  });
  it.each([
    ["Send prompt", idle, "prompt", "Prompt accepted."],
    ["Steer now", working, "steer", "Steering message accepted."],
    ["Queue follow-up", working, "follow-up", "Follow-up queued."],
  ] as const)(
    "sends the chosen message to the exact run for %s",
    async (button, run, command, status) => {
      const { fetch, messages } = show(run);
      const dialog = await compose();
      expect(fetch.mock.calls[0]?.[0]).toBe("/api/rpc/agent.inspect");
      expect(JSON.parse(fetch.mock.calls[0]?.[1].body as string)).toEqual({
        id: "B-21",
        runId: "run/21",
      });
      expect(dialog.getByRole("link").getAttribute("href")).toBe(
        "/agents?run=run%2F21&project=aletha",
      );
      fireEvent.click(dialog.getByRole("button", { name: button }));
      expect(await screen.findByText(status)).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(messages).toEqual([
        {
          url: `/api/rpc/agent.${command}`,
          input: { id: "B-21", runId: "run/21", message: "Save the logs." },
        },
      ]);
    },
  );

  it("only offers a follow-up for a working agent without steering", async () => {
    show({ ...idle, state: "working" });
    const dialog = await compose();
    expect(dialog.getByRole("button", { name: "Queue follow-up" })).toBeTruthy();
    expect(dialog.queryByRole("button", { name: "Steer now" })).toBeNull();
    expect(dialog.queryByRole("button", { name: "Send prompt" })).toBeNull();
  });

  it("sends a blocked run to its exact request, retaining the project", async () => {
    show({ ...idle, runtime: "t3", state: "blocked" });
    const link = await screen.findByRole("link", { name: "View request in Agents" });
    expect(link.getAttribute("href")).toBe("/agents?run=run%2F21&project=aletha");
    expect(screen.queryByRole("button", { name: "Message agent" })).toBeNull();
    expect(screen.queryByText("Open in Agents")).toBeNull();
  });

  it("keeps the draft while a pending approval interrupts a turn, then follows the same run", async () => {
    const { client, messages } = show(working);
    const dialog = await compose();
    const key = ["agent.inspect", { id: working.taskId, runId: working.id }];
    client.setQueryData(key, {
      run: { ...working, permissions: [{ requestId: "p", title: "Test", options: [] }] },
      logs: [],
    });
    const request = await dialog.findByRole("link", { name: "View request in Agents" });
    expect(request.getAttribute("href")).toBe("/agents?run=run%2F21&project=aletha");
    expect(dialog.queryByRole("button", { name: "Steer now" })).toBeNull();
    expect(dialog.queryByRole("button", { name: "Queue follow-up" })).toBeNull();
    client.setQueryData(key, { run: { ...working, state: "idle" }, logs: [] });
    expect(await dialog.findByRole("button", { name: "Send prompt" })).toBeTruthy();
    expect(dialog.getByDisplayValue(/Save the logs/)).toBeTruthy();
    expect(messages).toEqual([]);
  });

  it("addresses a reviewer when the current stage belongs to that role", async () => {
    const run: AgentRun = { ...idle, role: "reviewer" };
    show(run, { ...taskFor(run), stage: "reviewing" });
    const dialog = await compose();
    expect(dialog.getByText(/Reviewer on ACP/)).toBeTruthy();
    expect(dialog.getByRole("button", { name: "Send prompt" })).toBeTruthy();
  });

  it.each([
    ["unknown status", { ...idle, state: "unknown" }],
    ["wrong task", { ...idle, taskId: "B-22" }],
    ["wrong project", { ...idle, projectId: "elsewhere" }],
    ["wrong role", { ...idle, role: "reviewer" }],
    ["wrong run", { ...idle, id: "a-different-run" }],
    ["ended", { ...idle, endedAt: idle.startedAt }],
  ] as const)("offers no direct message for %s", async (_, run) => {
    const { client } = show(run, taskFor(idle));
    await waitFor(() => {
      expect(client.isFetching()).toBe(0);
    });
    expect(screen.queryByRole("button", { name: "Message agent" })).toBeNull();
    expect(screen.getByText("Open in Agents")).toBeTruthy();
  });

  it("never inspects an inactive, stale, held or previous role", () => {
    const task = taskFor(idle);
    const { update, fetch } = show(idle, { ...task, stale: true });
    update({ ...task, status: "paused" });
    update({ ...task, automation_held: true });
    update({ ...task, stage: "reviewing" });
    update({ ...task, stage: "validating" });
    update({ ...task, agent: null });
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Message agent" })).toBeNull();
  });

  it("leaves a draft available to copy when a new run takes over", async () => {
    const { update, messages } = show(idle);
    const dialog = await compose();
    update(taskFor({ ...idle, id: "run-22" }));
    expect(dialog.getByDisplayValue(/Save the logs/)).toBeTruthy();
    expect(dialog.getByRole("link").getAttribute("href")).toBe(
      "/agents?run=run%2F21&project=aletha",
    );
    expect(dialog.queryByRole("button", { name: "Send prompt" })).toBeNull();
    expect(messages).toEqual([]);
  });

  it.each([
    ["refused", "The turn has changed.", /The turn has changed/],
    ["unknown status", { ...idle, state: "unknown" }, /Delivery is uncertain/],
    ["another run", { ...idle, id: "another" }, /Delivery is uncertain/],
  ] as const)("retains the draft without claiming delivery on %s", async (_, reply, error) => {
    show(idle, taskFor(idle), reply);
    const dialog = await compose();
    fireEvent.click(dialog.getByRole("button", { name: "Send prompt" }));
    expect(await dialog.findByText(error)).toBeTruthy();
    expect(dialog.getByDisplayValue(/Save the logs/)).toBeTruthy();
    expect(screen.queryByText("Prompt accepted.")).toBeNull();
  });
});
