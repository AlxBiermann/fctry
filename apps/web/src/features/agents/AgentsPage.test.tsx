import {
  agentLogSchema,
  agentRunSchema,
  taskSummarySchema,
  type AgentRun,
  type T3Run,
} from "@fctry/core";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentsPage, type AgentsPageProps } from "./AgentsPage.tsx";
import { logsFixture, runFixture, runsFixture, taskFixture, tasksFixture } from "./fixtures.ts";
import {
  accessOf,
  controlsOf,
  countRuns,
  groupOf,
  roleLine,
  selectRun,
  shouldRefresh,
  startableTasks,
  threadHref,
} from "./runs.ts";

afterEach(cleanup);

const AT = "2026-12-13T09:40:00.000Z";

function runById(id: string): AgentRun {
  const run = runsFixture.find((entry) => entry.id === id);
  if (run === undefined) throw new Error(`no fixture run ${id}`);
  return run;
}

function taskById(id: string) {
  const task = tasksFixture.find((entry) => entry.id === id);
  if (task === undefined) throw new Error(`no fixture task ${id}`);
  return task;
}

/** The composer form, where a message's answer shows. */
function composer(): HTMLElement {
  const form = screen.getByRole("textbox", { name: "Message to the agent" }).closest("form");
  if (form === null) throw new Error("no composer form");
  return form;
}

function renderPage(props: Partial<AgentsPageProps> = {}) {
  const all: AgentsPageProps = {
    runs: runsFixture,
    selected: runById("run-14"),
    missing: null,
    logs: logsFixture,
    logsError: null,
    tasks: tasksFixture,
    tasksError: null,
    scope: "aletha",
    settingsHref: "/settings/agents?project=aletha",
    newTaskHref: "/?new=1&project=aletha",
    onSelect: () => undefined,
    onCommand: () => Promise.resolve(),
    onStart: () => Promise.resolve(),
    ...props,
  };
  return { ...render(<AgentsPage {...all} />), props: all };
}

describe("AgentsPage", () => {
  it("the fixtures parse with the core schemas", () => {
    for (const run of runsFixture) agentRunSchema.parse(run);
    for (const line of logsFixture) agentLogSchema.parse(line);
    for (const task of tasksFixture) taskSummarySchema.parse(task);
  });

  it("groups the runs by what they need and counts a run of unknown state apart", () => {
    renderPage();
    expect(screen.getByText("2 running, 1 needs you, 1 state unknown, 1 ended.")).toBeTruthy();
    const list = screen.getByRole("region", { name: "Agent runs" });
    const groups = within(list)
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.textContent);
    expect(groups).toEqual(["Needs you 1", "Working 1", "State unknown 1", "Recent 1"]);
    const current = within(list).getByRole("button", { current: true });
    expect(current.textContent).toContain("B-14");
  });

  it("prefers reported values and distinguishes unconfirmed settings from unknown values", () => {
    const run = runFixture({
      id: "r1",
      taskId: "B-14",
      launch: { stage: "building", model: "default-model", effort: "high" },
      model: "actual-model",
    });
    const { props, rerender } = renderPage({ runs: [run], selected: run });
    const current = screen.getByRole("button", { current: true });
    expect(current.textContent).toContain("actual-model");
    expect(current.textContent).not.toContain("default-model");
    const console = screen.getByRole("region", { name: /B-14/ });
    expect(console.textContent).toContain("Model actual-model");
    expect(console.textContent).toContain("Effort high (configured)");
    const old = runById("run-9");
    rerender(<AgentsPage {...props} runs={[old]} selected={old} />);
    expect(screen.getAllByText("Not reported")).toHaveLength(2);
  });

  it("answers an approval with the exact option and shows the daemon's refusal", async () => {
    const onCommand = vi.fn(() =>
      Promise.reject(new Error("The request perm-1 is no longer pending.")),
    );
    renderPage({ onCommand });
    const request = screen.getByRole("group", {
      name: "Run pnpm test in /r/aletha/.worktrees/B-14",
    });
    fireEvent.click(within(request).getByRole("button", { name: "Allow once" }));
    expect(onCommand).toHaveBeenCalledWith(runById("run-14"), {
      kind: "respond",
      requestId: "perm-1",
      optionId: "allow-once",
    });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("The request perm-1 is no longer pending.");
    // The refusal shows with the approvals, not above the console.
    expect(request.parentElement?.contains(alert)).toBe(true);
    expect(
      within(request).getByRole<HTMLButtonElement>("button", { name: "Allow once" }).disabled,
    ).toBe(false);
  });

  it("sets lasting answers apart under a warning and sends exactly the option chosen", () => {
    const onCommand = vi.fn<AgentsPageProps["onCommand"]>().mockResolvedValue(undefined);
    const asking = runFixture({
      id: "run-80",
      taskId: "B-80",
      state: "blocked",
      permissions: [
        {
          requestId: "perm-8",
          title: "Write to .env",
          options: [
            { id: "no", name: "Reject", kind: "reject_once" },
            { id: "always", name: "Always allow", kind: "allow_always" },
            { id: "once", name: "Allow once", kind: "allow_once" },
            { id: "never", name: "Always reject", kind: "reject_always" },
          ],
        },
      ],
    });
    renderPage({ runs: [asking], selected: asking, onCommand });
    const request = screen.getByRole("group", { name: "Write to .env" });
    const lasting = within(request).getByRole("group", { name: "Lasting answers" });
    expect(within(lasting).getByText(/runtime decides how far they reach/)).toBeTruthy();
    expect(
      within(lasting)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Always allow", "Always reject"]);
    // Allow once leads the answers for this request alone, ahead of the provider's order.
    const single = within(request)
      .getAllByRole("button")
      .filter((button) => !lasting.contains(button))
      .map((button) => button.textContent);
    expect(single).toEqual(["Allow once", "Reject"]);
    fireEvent.click(within(lasting).getByRole("button", { name: "Always allow" }));
    expect(onCommand).toHaveBeenCalledWith(asking, {
      kind: "respond",
      requestId: "perm-8",
      optionId: "always",
    });
  });

  it("offers Pi's choices as they come, with no lasting answers and no primary guessed", () => {
    const asking = runFixture({
      id: "run-81",
      taskId: "B-81",
      runtime: "pi",
      state: "blocked",
      permissions: [
        {
          requestId: "permission-1",
          title: "Which base branch?",
          options: [
            { id: "0", name: "main", kind: "select" },
            { id: "1", name: "next", kind: "select" },
          ],
        },
        {
          requestId: "permission-2",
          title: "Delete the cache?",
          options: [
            { id: "yes", name: "Yes", kind: "allow_once" },
            { id: "no", name: "No", kind: "reject_once" },
          ],
        },
      ],
    });
    renderPage({ runs: [asking], selected: asking });
    const choice = screen.getByRole("group", { name: "Which base branch?" });
    expect(
      within(choice)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["main", "next"]);
    expect(within(choice).queryByRole("group", { name: "Lasting answers" })).toBeNull();
    const confirm = screen.getByRole("group", { name: "Delete the cache?" });
    expect(
      within(confirm)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Yes", "No"]);
  });

  it("prompts an idle run and keeps the draft when the prompt is refused", async () => {
    const idle = runFixture({ id: "run-30", taskId: "B-30", state: "idle" });
    const onCommand = vi
      .fn<AgentsPageProps["onCommand"]>()
      .mockRejectedValueOnce(new Error("The agent of B-30 is working; prompt it once it is idle."))
      .mockResolvedValueOnce(undefined);
    const task = taskFixture({
      id: "B-30",
      title: "Retry on timeout",
      kind: "build",
      stage: "building",
      status: "active",
    });
    renderPage({ runs: [idle], selected: idle, tasks: [task], onCommand });
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message to the agent" });
    fireEvent.change(box, { target: { value: "  Run the gate again.  " } });
    fireEvent.click(screen.getByRole("button", { name: "Send prompt" }));
    expect(onCommand).toHaveBeenLastCalledWith(idle, {
      kind: "prompt",
      message: "Run the gate again.",
    });
    // The refusal shows beside the message and its send button.
    expect((await within(composer()).findByRole("alert")).textContent).toContain("is working");
    expect(box.value).toBe("  Run the gate again.  ");

    fireEvent.click(screen.getByRole("button", { name: "Send prompt" }));
    await waitFor(() => {
      expect(box.value).toBe("");
    });
    expect(within(composer()).getByRole("status").textContent).toBe("Prompt sent.");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps an unsent draft readable once its run ended, in place of the daemon's refusal", async () => {
    const idle = runFixture({ id: "run-33", taskId: "B-33", state: "idle" });
    const onCommand = vi
      .fn<AgentsPageProps["onCommand"]>()
      .mockRejectedValueOnce(new Error("Run run-33 is no longer live."));
    const task = taskFixture({
      id: "B-33",
      title: "Retry on timeout",
      kind: "build",
      stage: "building",
      status: "active",
    });
    const { rerender, props } = renderPage({
      runs: [idle],
      selected: idle,
      tasks: [task],
      onCommand,
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Message to the agent" }), {
      target: { value: "Run the gate again." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send prompt" }));
    await within(composer()).findByRole("alert");

    const ended = { ...idle, state: "stopped" as const, endedAt: AT };
    rerender(<AgentsPage {...props} runs={[ended]} selected={ended} />);
    const unsent = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Unsent message" });
    expect(unsent.value).toBe("Run the gate again.");
    expect(unsent.readOnly).toBe(true);
    expect(screen.getByText(/ended before this message was sent/)).toBeTruthy();
    expect(screen.queryByText(/run-33/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Send prompt" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Discard message" }));
    expect(screen.queryByRole("textbox", { name: "Unsent message" })).toBeNull();
  });

  it("keeps what the human typed while a prompt was sent, and the draft while the agent works", async () => {
    const idle = runFixture({ id: "run-32", taskId: "B-32", state: "idle" });
    const answer = Promise.withResolvers<undefined>();
    const onCommand = vi.fn<AgentsPageProps["onCommand"]>(() => answer.promise);
    const task = taskFixture({
      id: "B-32",
      title: "Retry on timeout",
      kind: "build",
      stage: "building",
      status: "active",
    });
    const { rerender, props } = renderPage({
      runs: [idle],
      selected: idle,
      tasks: [task],
      onCommand,
    });
    const box = () =>
      screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message to the agent" });
    fireEvent.change(box(), { target: { value: "Run the gate again." } });
    fireEvent.click(screen.getByRole("button", { name: "Send prompt" }));
    fireEvent.change(box(), { target: { value: "Run the gate again. Then check the lint." } });
    answer.resolve(undefined);
    await waitFor(() => {
      expect(within(composer()).getByRole("status").textContent).toBe("Prompt sent.");
    });
    expect(box().value).toBe("Run the gate again. Then check the lint.");

    // While the run takes no message the composer closes; the unsent draft comes back with it.
    const starting = { ...idle, state: "starting" as const };
    rerender(<AgentsPage {...props} runs={[starting]} selected={starting} />);
    expect(screen.queryByRole("textbox", { name: "Message to the agent" })).toBeNull();
    rerender(<AgentsPage {...props} runs={[idle]} selected={idle} />);
    expect(box().value).toBe("Run the gate again. Then check the lint.");
  });

  it("offers steer and follow-up only to a working run whose runtime takes them", () => {
    const { rerender, props } = renderPage({ selected: runById("run-12") });
    expect(screen.getByRole("button", { name: "Steer" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Queue follow-up" })).toBeTruthy();
    // Each button's effect is said once, with the key that sends.
    expect(
      screen.getByText(
        "Steer reaches the agent before its next step; a follow-up waits until this turn ends. Ctrl+Enter or ⌘+Enter: Steer.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send prompt" })).toBeNull();
    expect(screen.getByRole("button", { name: "Interrupt turn" })).toBeTruthy();

    const acpWorking = runFixture({ id: "run-31", taskId: "B-31", state: "working" });
    const task = taskFixture({
      id: "B-31",
      title: "Retry on timeout",
      kind: "build",
      stage: "building",
      status: "active",
    });
    rerender(<AgentsPage {...props} runs={[acpWorking]} selected={acpWorking} tasks={[task]} />);
    expect(screen.queryByRole("button", { name: "Steer" })).toBeNull();
    expect(screen.getByRole("button", { name: "Queue follow-up" })).toBeTruthy();
    const terminal = {
      ...runById("run-2"),
      taskId: task.id,
      role: "worker" as const,
      state: "working" as const,
    };
    rerender(<AgentsPage {...props} runs={[terminal]} selected={terminal} tasks={[task]} />);
    expect(screen.queryByRole("textbox", { name: "Message to the agent" })).toBeNull();
    expect(screen.getByText(/interrupt the turn to prompt it/)).toBeTruthy();
  });

  it("stops only after the confirmation and keeps the dialog open on a failure", async () => {
    const onCommand = vi
      .fn<AgentsPageProps["onCommand"]>()
      .mockRejectedValueOnce(new Error("herdr is not reachable."));
    renderPage({ selected: runById("run-2"), onCommand });
    expect(screen.queryByRole("button", { name: "Stop agent" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More agent actions" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop agent" }));
    expect(onCommand).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "Stop the agent of F-2?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Stop agent" }));
    expect(onCommand).toHaveBeenCalledWith(runById("run-2"), { kind: "stop" });
    expect((await within(dialog).findByRole("alert")).textContent).toBe("herdr is not reachable.");
    expect(screen.getByRole("dialog", { name: "Stop the agent of F-2?" })).toBe(dialog);
  });

  it("opens the stop dialog on Cancel, never stops on a submit and ignores a second click", () => {
    const stop = Promise.withResolvers<undefined>();
    const onCommand = vi.fn<AgentsPageProps["onCommand"]>(() => stop.promise);
    renderPage({ selected: runById("run-2"), onCommand });
    expect(screen.queryByRole("button", { name: "Stop agent" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More agent actions" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop agent" }));
    const dialog = screen.getByRole("dialog", { name: "Stop the agent of F-2?" });
    const cancel = within(dialog).getByRole("button", { name: "Cancel" });
    expect(document.activeElement).toBe(cancel);
    // `Enter` in the dialog submits its form; that alone must not stop the agent.
    fireEvent.submit(cancel.closest("form") ?? dialog);
    expect(onCommand).not.toHaveBeenCalled();

    const confirm = within(dialog).getByRole("button", { name: "Stop agent" });
    fireEvent.click(confirm);
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(confirm);
    expect(onCommand).toHaveBeenCalledTimes(1);
    expect(within(dialog).getByText("Stopping the agent.")).toBeTruthy();
    stop.resolve(undefined);
  });

  it("prompts a herdr run of unknown state and shows its terminal", () => {
    const onCommand = vi.fn(() => Promise.resolve());
    renderPage({ selected: runById("run-2"), onCommand });
    expect(screen.getByRole("button", { name: "Send prompt" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show terminal" }));
    expect(onCommand).toHaveBeenCalledWith(runById("run-2"), { kind: "focus" });
  });

  it("keeps resume after a failed launch but not after a replacement attached", () => {
    const ended = runById("run-9");
    const { rerender, props } = renderPage({ selected: ended });
    expect(screen.getByRole("button", { name: "Resume agent" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stop agent" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Message to the agent" })).toBeNull();

    const failed = { ...ended, id: "failed", state: "failed" as const, attachedAt: null };
    rerender(<AgentsPage {...props} runs={[failed, ...runsFixture]} selected={ended} />);
    expect(screen.getByRole("button", { name: "Resume agent" })).toBeTruthy();
    const replaced = { ...ended, id: "replacement" };
    rerender(<AgentsPage {...props} runs={[failed, replaced, ...runsFixture]} selected={ended} />);
    expect(screen.queryByRole("button", { name: "Resume agent" })).toBeNull();

    const newer = runFixture({ id: "run-10", taskId: "B-9", state: "working" });
    rerender(<AgentsPage {...props} runs={[newer, ...runsFixture]} selected={ended} />);
    expect(screen.queryByRole("button", { name: "Resume agent" })).toBeNull();
  });

  it("drops the answer of a run that is no longer open", async () => {
    const answer = Promise.withResolvers<undefined>();
    const { rerender, props } = renderPage({
      selected: runById("run-12"),
      onCommand: () => answer.promise,
    });
    fireEvent.click(screen.getByRole("button", { name: "Interrupt turn" }));
    rerender(<AgentsPage {...props} selected={runById("run-2")} />);
    answer.reject(new Error("The run run-12 ended."));
    await Promise.resolve();
    await Promise.resolve();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Interrupt turn" }).disabled).toBe(
      false,
    );
  });

  it("says why the log is missing instead of showing an empty one", () => {
    const { rerender, props } = renderPage({ logs: undefined });
    expect(screen.getByText("Reading the log.")).toBeTruthy();
    rerender(<AgentsPage {...props} logs={undefined} logsError="The run run-14 is not known." />);
    expect(screen.queryByText("Reading the log.")).toBeNull();
    expect(screen.getByRole("alert").textContent).toBe("The run run-14 is not known.");
    rerender(<AgentsPage {...props} logs={[]} />);
    expect(screen.getByText("No output yet.")).toBeTruthy();
    // An ended run says it wrote nothing, not that output is still to come.
    rerender(<AgentsPage {...props} logs={[]} selected={runById("run-9")} />);
    expect(screen.getByText("This run wrote no output.")).toBeTruthy();
    expect(screen.queryByText("No output yet.")).toBeNull();
  });

  it("points to the terminal instead of an empty log for a runtime that streams none", () => {
    const onCommand = vi.fn<AgentsPageProps["onCommand"]>().mockResolvedValue(undefined);
    const { rerender, props } = renderPage({ selected: runById("run-2"), logs: [], onCommand });
    expect(screen.queryByRole("log")).toBeNull();
    expect(
      screen.getByRole("heading", { name: "This agent works in a herdr terminal" }),
    ).toBeTruthy();
    // One way to the terminal: the prominent one, not a second in the controls.
    const show = screen.getAllByRole("button", { name: "Show terminal" });
    expect(show).toHaveLength(1);
    fireEvent.click(show[0] ?? document.body);
    expect(onCommand).toHaveBeenCalledWith(runById("run-2"), { kind: "focus" });

    const ended = { ...runById("run-2"), state: "stopped" as const, endedAt: AT };
    rerender(<AgentsPage {...props} runs={[ended]} selected={ended} />);
    expect(
      screen.getByRole("heading", { name: "This run worked in a herdr terminal" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show terminal" })).toBeNull();
    expect(screen.queryByText(/yet/)).toBeNull();
  });

  it("starts an agent only for tasks without a live run and shows a refusal", async () => {
    const onStart = vi.fn<AgentsPageProps["onStart"]>(() =>
      Promise.reject(new Error("guard_failed: B-20 waits in a human stage.")),
    );
    renderPage({ onStart });
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }));
    const dialog = screen.getByRole("dialog", { name: "Start an agent" });
    const select = within(dialog).getByRole<HTMLSelectElement>("combobox", { name: "Task" });
    expect([...select.options].map((option) => option.value)).toEqual(["B-20", "B-9"]);
    const field = within(dialog).getByRole<HTMLTextAreaElement>("textbox", {
      name: /Steering prompt/,
    });
    fireEvent.change(field, { target: { value: "For B-20 only." } });
    fireEvent.change(select, { target: { value: "B-9" } });
    expect(field.value).toBe("");
    expect(within(dialog).getByRole("button", { name: "Resume agent" })).toBeTruthy();
    fireEvent.change(select, { target: { value: "B-20" } });
    fireEvent.change(field, { target: { value: "  Read the diff first.  " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Start agent" }));
    expect(onStart).toHaveBeenCalledWith(taskById("B-20"), "Read the diff first.");
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "guard_failed: B-20 waits in a human stage.",
    );
  });

  it("opens only the starting run's approval before Pi acknowledges the launch", async () => {
    const launch = Promise.withResolvers<undefined>();
    const onSelect = vi.fn();
    const { rerender, props } = renderPage({ onSelect, onStart: () => launch.promise });
    const open = screen.getByRole("button", { name: "Start agent" });
    fireEvent.click(open);
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Start agent" }),
    );
    rerender(<AgentsPage {...props} tasks={[]} />);
    expect(screen.getByText("Waiting for the daemon.")).toBeTruthy();
    expect(onSelect).not.toHaveBeenCalled();
    const startup = {
      ...runById("run-14"),
      id: "starting",
      taskId: "B-20",
      attachedAt: null,
    };
    rerender(<AgentsPage {...props} runs={[startup, ...runsFixture]} />);
    expect(onSelect).toHaveBeenCalledWith(startup.id);
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(open);
    launch.resolve(undefined);
    await launch.promise;
    expect(screen.getByRole("combobox", { name: "Task" })).toBeTruthy();
  });

  it("follows a resumed conversation awaiting approval before the resume RPC resolves", () => {
    const resume = Promise.withResolvers<undefined>();
    const onSelect = vi.fn();
    const { rerender, props } = renderPage({
      selected: runById("run-9"),
      onSelect,
      onCommand: () => resume.promise,
    });
    fireEvent.click(screen.getByRole("button", { name: "Resume agent" }));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Resume agent" }),
    );
    expect(onSelect).not.toHaveBeenCalled();
    const next = { ...runById("run-14"), id: "resuming", taskId: "B-9", attachedAt: null };
    rerender(<AgentsPage {...props} runs={[next, ...runsFixture]} />);
    expect(onSelect).toHaveBeenCalledWith(next.id);
    resume.resolve(undefined);
  });

  it("accepts an answer while the prompt that asked for it is still pending", async () => {
    const prompt = Promise.withResolvers<undefined>();
    const onCommand = vi.fn<AgentsPageProps["onCommand"]>().mockResolvedValue(undefined);
    onCommand.mockReturnValueOnce(prompt.promise);
    const blocked = runById("run-14");
    const idle = { ...blocked, state: "idle" as const, permissions: [] };
    const { rerender, props } = renderPage({ selected: idle, onCommand });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "retry" } });
    fireEvent.click(screen.getByRole("button", { name: "Send prompt" }));
    rerender(<AgentsPage {...props} selected={blocked} />);
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    expect(onCommand).toHaveBeenLastCalledWith(blocked, {
      kind: "respond",
      requestId: "perm-1",
      optionId: "reject-once",
    });
    await screen.findByText("Answer sent.");
    rerender(<AgentsPage {...props} selected={idle} />);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send prompt" }).disabled).toBe(
      true,
    );
    prompt.resolve(undefined);
    await screen.findByText("Prompt sent.");
  });

  it("can start the reviewer even with the previous worker still idle", () => {
    const worker = runFixture({ id: "worker", taskId: "B-20", state: "idle" });
    const onStart = vi.fn<AgentsPageProps["onStart"]>().mockResolvedValue(undefined);
    const tasks = tasksFixture.map((entry) =>
      entry.id === "B-20"
        ? {
            ...entry,
            stage: "reviewing",
            agentRole: "reviewer" as const,
            stageDriver: "agent" as const,
          }
        : entry,
    );
    renderPage({ runs: [worker], selected: worker, tasks, onStart });
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Start agent" }));
    expect(onStart).toHaveBeenCalledWith(
      expect.objectContaining({ id: "B-20", stage: "reviewing" }),
      "",
    );
  });

  it("does not claim there is no task while the tasks load or failed to load", () => {
    const { rerender, props } = renderPage({ tasks: undefined });
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }));
    expect(screen.getByText("Reading the tasks.")).toBeTruthy();
    rerender(<AgentsPage {...props} tasks={undefined} tasksError="The daemon is not reachable." />);
    const dialog = screen.getByRole("dialog", { name: "Start an agent" });
    expect(within(dialog).getByRole("alert").textContent).toBe("The daemon is not reachable.");
    expect(within(dialog).queryByRole("button", { name: "Start agent" })).toBeNull();
  });

  it("keeps the chosen task when the list changes and never starts another in its place", async () => {
    const onStart = vi.fn<AgentsPageProps["onStart"]>().mockResolvedValue(undefined);
    const { rerender, props } = renderPage({ onStart });
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }));
    const dialog = screen.getByRole("dialog", { name: "Start an agent" });
    const select = within(dialog).getByRole<HTMLSelectElement>("combobox", { name: "Task" });
    expect(select.value).toBe("B-20");

    // A reorder keeps the first task that was shown, not the new first one.
    rerender(<AgentsPage {...props} tasks={[...tasksFixture].reverse()} />);
    expect(select.value).toBe("B-20");

    fireEvent.change(select, { target: { value: "B-9" } });
    // B-9 got an agent meanwhile: the dialog asks for another task instead of taking B-20.
    const withAgent = tasksFixture.map((entry) =>
      entry.id === "B-9"
        ? { ...entry, agent: { label: "Worker", harness: "pi", runId: "run-99" } }
        : entry,
    );
    rerender(<AgentsPage {...props} tasks={withAgent} />);
    expect(
      within(dialog).getByText("B-9 no longer waits for an agent. Pick another task."),
    ).toBeTruthy();
    expect(select.value).toBe("");
    const start = within(dialog).getByRole<HTMLButtonElement>("button", { name: "Start agent" });
    expect(start.disabled).toBe(true);
    fireEvent.submit(start.closest("form") ?? dialog);
    expect(onStart).not.toHaveBeenCalled();

    // The task coming back restores the human's own choice.
    rerender(<AgentsPage {...props} tasks={tasksFixture} />);
    expect(select.value).toBe("B-9");
    fireEvent.click(within(dialog).getByRole("button", { name: "Resume agent" }));
    await waitFor(() => {
      expect(onStart).toHaveBeenCalledWith(taskById("B-9"), "");
    });
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it("pins the first task once the tasks arrive after the dialog opened", () => {
    const { rerender, props } = renderPage({ tasks: undefined });
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }));
    rerender(<AgentsPage {...props} tasks={tasksFixture} />);
    const select = screen.getByRole<HTMLSelectElement>("combobox", { name: "Task" });
    expect(select.value).toBe("B-20");
    rerender(<AgentsPage {...props} tasks={[...tasksFixture].reverse()} />);
    expect(select.value).toBe("B-20");
  });

  it("continues a task paused in its gate from the start dialog", () => {
    const onStart = vi.fn<AgentsPageProps["onStart"]>().mockResolvedValue(undefined);
    const gate = taskFixture({
      id: "B-40",
      title: "Cache headers",
      kind: "build",
      stage: "validating",
      status: "paused",
      agentRole: null,
      stageDriver: "system",
    });
    renderPage({ tasks: [gate], onStart });
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }));
    const dialog = screen.getByRole("dialog", { name: "Start an agent" });
    expect(
      within(dialog).getByText(
        /paused at validating\. Continue this stage without starting an agent/,
      ),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Continue task" }));
    expect(onStart).toHaveBeenCalledWith(gate, "");
  });

  it("continues a review paused in triage from the start dialog without an agent", () => {
    const onStart = vi.fn<AgentsPageProps["onStart"]>().mockResolvedValue(undefined);
    const triage = taskFixture({
      id: "R-3",
      title: "Review pull request #42",
      kind: "review",
      stage: "triage",
      status: "paused",
      agentRole: null,
      stageDriver: "human",
    });
    renderPage({ tasks: [triage], onStart });
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }));
    const dialog = screen.getByRole("dialog", { name: "Start an agent" });
    expect(
      within(dialog).getByText(/paused at triage\. Continue this stage without starting an agent/),
    ).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Resume agent" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Continue task" }));
    expect(onStart).toHaveBeenCalledWith(triage, "");
  });

  it("gives an old role's live run stop, interrupt and answers, but no prompt or pause", async () => {
    const worker = runFixture({
      id: "run-50",
      taskId: "B-50",
      state: "blocked",
      permissions: [
        {
          requestId: "perm-5",
          title: "Edit README.md",
          options: [{ id: "allow", name: "Allow", kind: "allow_once" }],
        },
      ],
    });
    const reviewing = taskFixture({
      id: "B-50",
      title: "Retry on timeout",
      kind: "build",
      stage: "reviewing",
      status: "active",
      agentRole: "reviewer",
    });
    const onCommand = vi.fn<AgentsPageProps["onCommand"]>().mockResolvedValue(undefined);
    const { rerender, props } = renderPage({
      runs: [worker],
      selected: worker,
      tasks: [reviewing],
      onCommand,
    });
    expect(screen.getByRole("button", { name: "Interrupt turn" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "More agent actions" }));
    expect(screen.getByRole("button", { name: "Stop agent" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Pause with handover" })).toBeNull();
    fireEvent.pointerDown(document.body);
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    expect(onCommand).toHaveBeenCalledWith(worker, {
      kind: "respond",
      requestId: "perm-5",
      optionId: "allow",
    });

    const idle = { ...worker, state: "idle" as const, permissions: [] };
    rerender(<AgentsPage {...props} runs={[idle]} selected={idle} />);
    expect(screen.queryByRole("textbox", { name: "Message to the agent" })).toBeNull();
    const menu = screen.getByRole("button", { name: "More agent actions" });
    await waitFor(() => {
      expect(menu).toHaveProperty("disabled", false);
    });
    fireEvent.click(menu);
    expect(screen.queryByRole("button", { name: "Pause with handover" })).toBeNull();
    expect(screen.getByRole("button", { name: "Stop agent" })).toBeTruthy();
    expect(screen.getByText(/no longer belongs to the worker/)).toBeTruthy();
  });

  it("offers no prompt or pause until the task's stage is read, nor for a paused task", () => {
    const idle = runFixture({ id: "run-60", taskId: "B-60", state: "idle" });
    const { rerender, props } = renderPage({ runs: [idle], selected: idle, tasks: undefined });
    expect(screen.queryByRole("textbox", { name: "Message to the agent" })).toBeNull();
    expect(screen.getByText("Reading the task’s stage before offering prompts.")).toBeTruthy();

    rerender(<AgentsPage {...props} tasks={undefined} tasksError="The daemon is not reachable." />);
    expect(screen.getByText(/could not be read, so prompts stay closed/)).toBeTruthy();

    const paused = taskFixture({
      id: "B-60",
      title: "Retry on timeout",
      kind: "build",
      stage: "building",
      status: "paused",
    });
    rerender(<AgentsPage {...props} tasks={[paused]} tasksError={null} />);
    expect(screen.queryByRole("textbox", { name: "Message to the agent" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More agent actions" }));
    expect(screen.queryByRole("button", { name: "Pause with handover" })).toBeNull();
    expect(screen.getByRole("button", { name: "Stop agent" })).toBeTruthy();
  });

  it("resumes an ended worker only while the task's stage still wants a worker", () => {
    const ended = runById("run-9");
    const reviewer = tasksFixture.map((entry) =>
      entry.id === "B-9" ? { ...entry, stage: "reviewing", agentRole: "reviewer" as const } : entry,
    );
    renderPage({ selected: ended, tasks: reviewer });
    expect(screen.queryByRole("button", { name: "Resume agent" })).toBeNull();
    expect(
      screen.getByText("This run has ended. Open the task to see its current stage."),
    ).toBeTruthy();
  });

  it("continues a task paused in its gate from its ended run without resuming an agent", () => {
    const ended = runFixture({ id: "run-70", taskId: "B-70", state: "paused", endedAt: AT });
    const gate = taskFixture({
      id: "B-70",
      title: "Retry on timeout",
      kind: "build",
      stage: "validating",
      status: "paused",
      agentRole: null,
      stageDriver: "system",
    });
    const onCommand = vi.fn<AgentsPageProps["onCommand"]>().mockResolvedValue(undefined);
    renderPage({ runs: [ended], selected: ended, tasks: [gate], onCommand });
    expect(screen.queryByRole("button", { name: "Resume agent" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continue task" }));
    expect(onCommand).toHaveBeenCalledWith(ended, { kind: "continue", pausedStage: "validating" });
  });

  it("continues a refinement paused at its spec approval from its ended run, naming that stage", () => {
    const ended = runFixture({ id: "run-71", taskId: "F-71", state: "paused", endedAt: AT });
    const spec = taskFixture({
      id: "F-71",
      title: "Plugin approval flow",
      kind: "refine",
      stage: "spec",
      status: "paused",
      agentRole: null,
      stageDriver: "human",
    });
    const onCommand = vi.fn<AgentsPageProps["onCommand"]>().mockResolvedValue(undefined);
    renderPage({ runs: [ended], selected: ended, tasks: [spec], onCommand });
    expect(screen.queryByRole("button", { name: "Resume agent" })).toBeNull();
    expect(screen.getByText(/paused in a stage no agent works/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continue task" }));
    expect(onCommand).toHaveBeenCalledWith(ended, { kind: "continue", pausedStage: "spec" });
  });

  it("resumes the agent of a paused task in the stage it was seen paused in", async () => {
    const ended = runById("run-9");
    const onCommand = vi.fn<AgentsPageProps["onCommand"]>().mockResolvedValue(undefined);
    const { rerender, props } = renderPage({ selected: ended, onCommand });
    fireEvent.click(screen.getByRole("button", { name: "Resume agent" }));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.change(dialog.getByRole("textbox", { name: /Steering prompt/ }), {
      target: { value: "Read the latest failure." },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Resume agent" }));
    expect(onCommand).toHaveBeenLastCalledWith(ended, {
      kind: "resume",
      pausedStage: "building",
      steering: "Read the latest failure.",
    });
    expect(await screen.findByText("Agent resumed.")).toBeTruthy();

    // A run whose task is active again (its agent ended) names no paused stage.
    const active = tasksFixture.map((entry) =>
      entry.id === "B-9" ? { ...entry, status: "active" as const } : entry,
    );
    rerender(<AgentsPage {...props} tasks={active} />);
    fireEvent.click(screen.getByRole("button", { name: "Resume agent" }));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Resume agent" }),
    );
    expect(onCommand).toHaveBeenLastCalledWith(ended, { kind: "resume" });
  });

  it("shows a run the address names but the list lacks as unavailable, not another run", () => {
    const onSelect = vi.fn();
    const { rerender, props } = renderPage({ selected: null, missing: "run-404", onSelect });
    expect(screen.getByRole("heading", { name: "This run is not available." })).toBeTruthy();
    expect(screen.getByText("run-404")).toBeTruthy();
    const list = screen.getByRole("region", { name: "Agent runs" });
    expect(within(list).queryByRole("button", { current: true })).toBeNull();
    expect(screen.queryByRole("log")).toBeNull();
    fireEvent.click(within(list).getByRole("button", { name: /B-12/ }));
    expect(onSelect).toHaveBeenCalledWith("run-12");

    rerender(<AgentsPage {...props} runs={[]} />);
    expect(screen.getByRole("heading", { name: "This run is not available." })).toBeTruthy();
    expect(screen.getByText(/Choose its project in the sidebar/)).toBeTruthy();
  });

  it("shows a directed empty state with the way to the agent settings", () => {
    renderPage({ runs: [], selected: null });
    expect(screen.getByRole("heading", { name: "No agent has run in aletha yet." })).toBeTruthy();
    expect(screen.getByRole("link", { name: "agent settings" }).getAttribute("href")).toBe(
      "/settings/agents?project=aletha",
    );
    expect(screen.getByRole("link", { name: "Create a task" }).getAttribute("href")).toBe(
      "/?new=1&project=aletha",
    );
    expect(screen.getByRole("button", { name: "Start agent" })).toBeTruthy();
  });

  it("picks a run on a narrow screen and keeps another run that needs you in reach", () => {
    const onSelect = vi.fn();
    renderPage({ selected: runById("run-12"), onSelect });
    const picker = screen.getByRole("region", { name: "Pick a run" });
    const select = within(picker).getByRole<HTMLSelectElement>("combobox", { name: "Run" });
    expect(select.value).toBe("run-12");
    expect([...select.querySelectorAll("optgroup")].map((group) => group.label)).toEqual([
      "Needs you (1)",
      "Working (1)",
      "State unknown (1)",
      "Recent (1)",
    ]);
    fireEvent.change(select, { target: { value: "run-9" } });
    expect(onSelect).toHaveBeenLastCalledWith("run-9");
    const waiting = within(picker).getByRole("group", { name: "Another run needs you" });
    fireEvent.click(within(waiting).getByRole("button", { name: /B-14/ }));
    expect(onSelect).toHaveBeenLastCalledWith("run-14");
  });

  it("shows the role and runtime a start uses, the stage by its title, and a manual copy", () => {
    const tasks = [
      taskFixture({
        id: "B-90",
        title: "Rate limits",
        kind: "build",
        stage: "building",
        stageTitle: "Building",
        status: "active",
        agentRuntime: "pi",
      }),
      taskFixture({
        id: "B-91",
        title: "Audit log",
        kind: "build",
        stage: "reviewing",
        stageTitle: "Review",
        status: "paused",
        agentRole: "reviewer",
        agentRuntime: null,
      }),
    ];
    renderPage({ tasks });
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }));
    const dialog = screen.getByRole("dialog", { name: "Start an agent" });
    const select = within(dialog).getByRole<HTMLSelectElement>("combobox", { name: "Task" });
    expect([...select.options].map((option) => option.textContent)).toEqual([
      "B-90 Rate limits (Building)",
      "B-91 Audit log (Review, paused)",
    ]);
    expect(within(dialog).getByText("Worker")).toBeTruthy();
    expect(within(dialog).getByText("Pi")).toBeTruthy();
    expect(within(dialog).queryByText(/pi --mode rpc/)).toBeNull();

    fireEvent.change(select, { target: { value: "B-91" } });
    expect(within(dialog).getByRole("button", { name: "Resume agent" })).toBeTruthy();
    expect(within(dialog).getByText("Reviewer")).toBeTruthy();
    expect(within(dialog).getByText("Manual start")).toBeTruthy();
    expect(within(dialog).getByText(/No runtime is enabled for the reviewer/)).toBeTruthy();
    expect(within(dialog).getByRole("link", { name: "agent settings" })).toBeTruthy();
  });

  it("links to a new task from the start dialog when no task waits for an agent", () => {
    renderPage({ tasks: [] });
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }));
    const dialog = screen.getByRole("dialog", { name: "Start an agent" });
    expect(within(dialog).getByRole("link", { name: "Create a task" }).getAttribute("href")).toBe(
      "/?new=1&project=aletha",
    );
    expect(within(dialog).queryByRole("combobox")).toBeNull();
  });
});

describe("T3 Code", () => {
  const ask = {
    requestId: "request-1",
    questions: [{ id: "why", header: "Rationale", question: "Why?", options: [] }],
  };
  const thread: T3Run = {
    threadId: "thread-7",
    projectId: "project-1",
    runId: "turn-3",
    link: "https://app.t3.codes/threads/local/thread-7",
    question: ask,
  };
  function t3Run(t3: T3Run = thread): AgentRun {
    return runFixture({
      id: "run-14",
      taskId: "B-14",
      runtime: "t3",
      harness: "T3 Code",
      state: "blocked",
      t3,
    });
  }

  it("requires confirmation to detach an unreachable T3 run without stopping the thread", async () => {
    const run = { ...t3Run(), state: "unknown" as const };
    const onCommand = vi.fn<AgentsPageProps["onCommand"]>().mockResolvedValue(undefined);
    renderPage({ runs: [run], selected: run, onCommand });
    fireEvent.click(screen.getByRole("button", { name: "More agent actions" }));
    fireEvent.click(screen.getByRole("button", { name: "Detach locally" }));
    const dialog = screen.getByRole("dialog", { name: "Detach B-14 locally?" });
    expect(dialog.textContent).toContain("may still be working in T3 Code");
    expect(onCommand).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Detach locally" }));
    expect(onCommand).toHaveBeenCalledWith(run, { kind: "detach" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("sends a complete, explicit reply for this run with exact question ids and option values", async () => {
    const run = t3Run({
      ...thread,
      question: {
        requestId: ask.requestId,
        questions: [
          {
            id: " scope ",
            header: "Coverage",
            question: "Where should this apply?",
            multiSelect: true,
            minSelections: 2,
            allowCustomAnswer: false,
            options: [
              {
                label: "Mobile",
                value: " mobile ",
                description: "iOS and Android",
                preview: "<b>All devices</b>",
              },
              { label: "Web", description: "" },
            ],
          },
          {
            id: "target",
            header: "Target",
            question: "Which release?",
            options: [{ label: "Current", value: "v1", description: "" }],
          },
          ...ask.questions,
          { id: "notes", header: "", question: "Notes?", options: [], required: false },
        ],
      },
    });
    const onCommand = vi.fn<AgentsPageProps["onCommand"]>().mockResolvedValue(undefined);
    renderPage({ runs: [run], selected: run, onCommand });
    const form = screen.getByRole("form", { name: "T3 Code questions" });
    const send = within(form).getByRole<HTMLButtonElement>("button", { name: "Send answers" });
    expect(screen.getByRole("button", { current: true }).textContent).toContain(
      "Waiting for input",
    );
    expect(screen.getByText("<b>All devices</b>")).toBeTruthy();
    expect(within(form).getAllByLabelText("Write your own")).toHaveLength(1);
    fireEvent.click(screen.getByLabelText(/Mobile/));
    fireEvent.click(screen.getByLabelText("Current"));
    fireEvent.change(screen.getByLabelText("Why?"), { target: { value: "  Lower latency  " } });
    expect(send.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("Web"));
    expect(send.disabled).toBe(false);
    fireEvent.submit(form);
    expect(onCommand).not.toHaveBeenCalled();
    fireEvent.click(send);
    expect(await screen.findByText("Reply sent to T3 Code.")).toBeTruthy();
    expect(onCommand).toHaveBeenCalledExactlyOnceWith(run, {
      kind: "answer",
      requestId: ask.requestId,
      answers: { " scope ": [" mobile ", "Web"], target: "v1", why: "Lower latency" },
    });
    expect(send.disabled).toBe(true);
  });

  it("allows custom and multiple selections without duplicates and keeps the draft after refusal", async () => {
    const run = t3Run({
      ...thread,
      question: {
        requestId: ask.requestId,
        questions: [
          {
            id: "paths",
            header: "Files",
            question: "Which paths?",
            options: [{ label: "src/", description: "" }],
            minSelections: 2,
            initialAnswer: "src/",
            multiSelect: true,
          },
        ],
      },
    });
    const onCommand = vi
      .fn<AgentsPageProps["onCommand"]>()
      .mockRejectedValueOnce(new Error("Thread unavailable."))
      .mockResolvedValue(undefined);
    renderPage({ runs: [run], selected: run, onCommand });
    const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send answer" });
    expect(onCommand).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("Write your own"));
    const text = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Custom answer" });
    fireEvent.change(text, { target: { value: "src/" } });
    expect(screen.getByRole("alert").textContent).toContain("only once");
    expect(send.disabled).toBe(true);
    fireEvent.change(text, { target: { value: "  lib/  \n tests/" } });
    fireEvent.click(send);
    expect(await screen.findByText("Thread unavailable.")).toBeTruthy();
    expect(text.value).toBe("  lib/  \n tests/");
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    expect(await screen.findByText("Reply sent to T3 Code.")).toBeTruthy();
    expect(onCommand).toHaveBeenLastCalledWith(run, {
      kind: "answer",
      requestId: ask.requestId,
      answers: { paths: ["src/", "lib/", "tests/"] },
    });
  });

  it("keeps a draft on refresh, but never reuses it on a replacement request or another run", async () => {
    const run = t3Run();
    const answer = Promise.withResolvers<undefined>();
    const onCommand = vi
      .fn<AgentsPageProps["onCommand"]>()
      .mockReturnValueOnce(answer.promise)
      .mockResolvedValue(undefined);
    const { rerender, props } = renderPage({ runs: [run], selected: run, onCommand });
    const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Why?" });
    const send = () => screen.getByRole<HTMLButtonElement>("button", { name: "Send answer" });
    fireEvent.change(field(), { target: { value: "First draft" } });
    rerender(<AgentsPage {...props} selected={t3Run()} />);
    expect(field().value).toBe("First draft");
    fireEvent.click(send());
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Sending…" }).disabled).toBe(true);
    const next = t3Run({ ...thread, question: { ...ask, requestId: "request-2" } });
    rerender(<AgentsPage {...props} runs={[next]} selected={next} />);
    expect(field().value).toBe("");
    answer.reject(new Error("First request expired."));
    await waitFor(() => {
      expect(send().disabled).toBe(true);
    });
    expect(screen.queryByText("First request expired.")).toBeNull();
    fireEvent.change(field(), { target: { value: "Second draft" } });
    const other = { ...next, id: "run-12", taskId: "B-12" };
    rerender(<AgentsPage {...props} runs={[other, next]} selected={other} />);
    expect(field().value).toBe("");
    expect(send().disabled).toBe(true);
    expect(onCommand).toHaveBeenCalledExactlyOnceWith(run, {
      kind: "answer",
      requestId: "request-1",
      answers: { why: "First draft" },
    });
    fireEvent.change(field(), { target: { value: "Third draft" } });
    fireEvent.click(send());
    expect(await screen.findByText("Reply sent to T3 Code.")).toBeTruthy();
    expect(onCommand).toHaveBeenLastCalledWith(other, {
      kind: "answer",
      requestId: "request-2",
      answers: { why: "Third draft" },
    });
  });

  it("keeps permissions in T3 even with stale questions and permission options", () => {
    const run = {
      ...t3Run({ ...thread, approval: true }),
      permissions: runById("run-14").permissions,
    };
    const onCommand = vi.fn<AgentsPageProps["onCommand"]>();
    renderPage({ runs: [run], selected: run, onCommand });
    expect(screen.getByText("Review this permission request in T3 Code.")).toBeTruthy();
    expect(screen.queryByRole("form")).toBeNull();
    expect(screen.queryByRole("button", { name: /Allow once|Send answer/ })).toBeNull();
    const link = screen.getByRole("link", { name: "Open in T3 Code" });
    expect(link.getAttribute("href")).toBe(thread.link);
    expect(link.getAttribute("rel")).toBe("noreferrer");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(onCommand).not.toHaveBeenCalled();
  });

  it("can answer an independent question while a permission stays pending in T3", async () => {
    const run = t3Run({ ...thread, approval: true });
    const onCommand = vi.fn<AgentsPageProps["onCommand"]>().mockResolvedValue(undefined);
    renderPage({ runs: [run], selected: run, onCommand });
    expect(screen.getByText("Review this permission request in T3 Code.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Allow|Approve/ })).toBeNull();
    fireEvent.change(screen.getByLabelText("Why?"), { target: { value: "Only for mobile" } });
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
    expect(await screen.findByText("Reply sent to T3 Code.")).toBeTruthy();
    expect(onCommand).toHaveBeenCalledExactlyOnceWith(run, {
      kind: "answer",
      requestId: "request-1",
      answers: { why: "Only for mobile" },
    });
  });

  it("retains but blocks a draft while ownership cannot be checked", () => {
    const run = t3Run();
    const { props, rerender } = renderPage({ runs: [run], selected: run });
    const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send answer" });
    fireEvent.change(screen.getByLabelText("Why?"), { target: { value: "A draft" } });
    expect(send.disabled).toBe(false);
    rerender(<AgentsPage {...props} tasksError="Unavailable" />);
    expect(send.disabled).toBe(true);
    expect(screen.getByText(/Could not verify the current task/)).toBeTruthy();
    rerender(<AgentsPage {...props} />);
    expect(screen.getByDisplayValue("A draft")).toBeTruthy();
    expect(send.disabled).toBe(false);
  });

  it("does not invent a free text field for a request without valid options", () => {
    const run = t3Run({
      ...thread,
      question: {
        requestId: ask.requestId,
        questions: ask.questions.map((q) => ({ ...q, allowCustomAnswer: false })),
      },
    });
    renderPage({ runs: [run], selected: run });
    expect(screen.getByText(/Open the thread in T3 Code to answer/)).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Send answer" })).toBeNull();
  });

  it("allows no replies after the run ends or loses ownership, and no blind prompts during a refresh", () => {
    const run = t3Run();
    const task = taskById("B-14");
    for (const other of [
      undefined,
      { ...task, agent: null },
      { ...task, agent: { label: "Worker", harness: "T3 Code", runId: "other" } },
      { ...task, automation_held: true },
      taskById("B-12"),
      { ...task, status: "paused" as const },
      { ...task, agentRole: "reviewer" as const },
    ]) {
      expect(controlsOf(run, accessOf([run], run, other)).answer).toBe(false);
    }
    const unknown = { ...run, state: "unknown" as const };
    const ended = { ...run, endedAt: AT };
    const { props, rerender } = renderPage({ runs: [unknown], selected: unknown });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(shouldRefresh(unknown)).toBe(true);
    expect(shouldRefresh(run)).toBe(true);
    expect(shouldRefresh(ended)).toBe(false);
    expect(shouldRefresh(runById("run-14"))).toBe(false);
    rerender(<AgentsPage {...props} runs={[ended]} selected={ended} />);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Send answer" })).toBeNull();
  });

  it("restricts the thread link to the hosted app or loopback and the displayed thread", () => {
    for (const link of [
      "http://localhost:3773/threads/local/thread-7",
      "http://127.0.0.1:3773/local/thread-7",
      "https://[::1]:3773/threads/local/thread-7",
    ])
      expect(threadHref({ ...thread, link })).toBe(link);
    for (const link of [
      "http://app.t3.codes/threads/local/thread-7",
      "https://app.t3.codes.example.org/threads/local/thread-7",
      "https://app.t3.codes/threads/local/other",
      "https://app.t3.codes/thread-7",
      "https://me:password@app.t3.codes/threads/local/thread-7",
      "https://app.t3.codes/threads/local/thread-7?token=secret",
      "http://127.0.0.1:3773/local/thread-7#",
      "javascript:alert(1)",
    ])
      expect(threadHref({ ...thread, link })).toBeNull();
  });
});

describe("runs", () => {
  it("opens the run in the address, else the one that needs you, else a live one", () => {
    expect(selectRun(runsFixture, "run-9")?.id).toBe("run-9");
    expect(selectRun(runsFixture.slice(1), undefined)?.id).toBe("run-12");
    expect(selectRun([], undefined)).toBeNull();
  });

  it("counts a live run of unknown state neither running nor idle", () => {
    expect(groupOf(runById("run-2"))).toBe("unknown");
    expect(countRuns(runsFixture)).toEqual({ running: 2, needsYou: 1, unknown: 1, ended: 1 });
    // A run of unknown state that asks for approval needs you first.
    const asking = { ...runById("run-2"), permissions: runById("run-14").permissions };
    expect(groupOf(asking)).toBe("needs-you");
  });

  it("labels a role with its runtime from either a run or a task's role and runtime", () => {
    expect(roleLine({ role: "reviewer", runtime: "acp" })).toBe("Reviewer on ACP");
    const worker = { role: "worker", runtime: "plugin/desk-worker" } as const;
    expect(roleLine(worker, [{ id: worker.runtime, name: "Workbench" }])).toBe(
      "Worker on Workbench",
    );
    expect(roleLine(worker)).toBe("Worker on Desk worker");
  });

  it("opens no other run when the one in the address is not listed", () => {
    expect(selectRun(runsFixture, "gone")).toBeNull();
    expect(selectRun([], "gone")).toBeNull();
  });

  it("offers no control but resume to an ended run", () => {
    const ended = runById("run-9");
    expect(controlsOf(ended, accessOf(runsFixture, ended, taskById("B-9")))).toEqual({
      messages: [],
      interrupt: false,
      pause: false,
      stop: false,
      resume: true,
      continue: false,
      focus: false,
      respond: false,
      answer: false,
    });
  });

  it("lets only the role the task's stage wants work or resume a run", () => {
    const worker = runFixture({ id: "w", taskId: "B-1", state: "idle" });
    const task = taskFixture({
      id: "B-1",
      title: "t",
      kind: "build",
      stage: "building",
      status: "active",
    });
    expect(accessOf([worker], worker, task)).toEqual({
      work: true,
      resume: false,
      continue: false,
    });
    expect(accessOf([worker], worker, { ...task, agentRole: "reviewer" }).work).toBe(false);
    expect(accessOf([worker], worker, { ...task, agentRole: null }).work).toBe(false);
    expect(accessOf([worker], worker, { ...task, status: "paused" }).work).toBe(false);
    expect(accessOf([worker], worker, undefined)).toEqual({
      work: false,
      resume: false,
      continue: false,
    });

    const stopped = { ...worker, state: "stopped" as const, endedAt: AT };
    expect(accessOf([stopped], stopped, task).resume).toBe(true);
    expect(accessOf([stopped], stopped, { ...task, agentRuntime: null }).resume).toBe(false);
    expect(accessOf([stopped], stopped, { ...task, agentRole: "reviewer" }).resume).toBe(false);
    expect(
      accessOf([stopped], stopped, {
        ...task,
        status: "paused",
        agentRole: null,
        stageDriver: "system",
      }),
    ).toEqual({ work: false, resume: false, continue: true });
    expect(
      accessOf([stopped], stopped, {
        ...task,
        status: "paused",
        agentRole: null,
        stageDriver: "human",
      }).continue,
    ).toBe(true);
  });

  it("offers Start agent only for tasks an agent can start or a gate can continue", () => {
    const base = { title: "t", kind: "build" } as const;
    const tasks = [
      taskFixture({ ...base, id: "B-1", stage: "building", status: "active" }),
      // An active task in its gate or a later human stage has no agent to start.
      taskFixture({
        ...base,
        id: "B-2",
        stage: "validating",
        status: "active",
        agentRole: null,
        stageDriver: "system",
      }),
      taskFixture({
        ...base,
        id: "B-3",
        stage: "approval",
        status: "active",
        agentRole: null,
        stageDriver: "human",
      }),
      taskFixture({
        ...base,
        id: "B-4",
        stage: "validating",
        status: "paused",
        agentRole: null,
        stageDriver: "system",
      }),
      taskFixture({
        ...base,
        id: "B-5",
        stage: "building",
        status: "active",
        agent: { label: "w", harness: "pi", runId: "run-5" },
      }),
      // Paused in a later human stage, it continues without an agent like a gate.
      taskFixture({
        ...base,
        id: "F-6",
        kind: "refine",
        stage: "spec",
        status: "paused",
        agentRole: null,
        stageDriver: "human",
      }),
      // A task whose process cannot be read is not offered.
      taskFixture({
        ...base,
        id: "B-7",
        stage: "gone",
        status: "paused",
        agentRole: null,
        stageDriver: null,
      }),
    ];
    expect(startableTasks(tasks).map((task) => task.id)).toEqual(["B-1", "B-4", "F-6"]);
  });
});
