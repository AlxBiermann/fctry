import {
  DEFAULT_LAUNCHERS,
  type AgentRun,
  type AgentRuntimeInfo,
  type Agents,
  type TaskDetail,
} from "@fctry/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runFixture } from "../agents/fixtures.ts";
import { DETAIL_FIXTURES } from "../detail/fixtures.ts";
import type { CopyText } from "../settings/AdminLayout.tsx";
import { COPY_LAUNCH_SENTENCE } from "./CopyLaunchDialog.tsx";
import type { Seen } from "./runtime.ts";
import { useLaunch, type LauncherId } from "./useLaunch.tsx";

function fixtureTask(id: string): TaskDetail {
  const fixture = DETAIL_FIXTURES.find((entry) => entry.id === id);
  if (fixture === undefined) throw new Error(`no detail fixture ${id}`);
  return fixture.task;
}

const fixture = DETAIL_FIXTURES.find(
  (entry) =>
    entry.task.worktree_path !== null &&
    entry.task.process_id === "core/build" &&
    entry.task.stage === "building",
);
if (fixture === undefined) throw new Error("no building fixture with a worktree");
const building: TaskDetail = { ...fixture.task, status: "active" };

type StartAnswer = { id: string } | { refuse: string };

interface Daemon {
  herdr: boolean;
  runtimes?: AgentRuntimeInfo[];
  agents?: Agents;
  /** The task's project's `settings.agents`. */
  project?: Agents;
  task?: TaskDetail;
  /** What `agent.resume` answers: a run, null for a stage no agent works, or a refusal. */
  resume?: StartAnswer | null;
  start?: StartAnswer | Promise<StartAnswer>;
  runs?: AgentRun[];
}

/** The daemon; records each command it is asked for with its input. */
function stubDaemon({
  herdr,
  runtimes,
  agents = {},
  project = {},
  task = building,
  start = { id: "run-1" },
  runs = [],
  resume = { id: "run-1" },
}: Daemon) {
  const calls: { name: string; input: unknown }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const name = url.replace("/api/rpc/", "");
    const input: unknown = JSON.parse(init.body as string);
    calls.push({ name, input });
    if (name === "agent.list") return Response.json({ ok: true, result: runs });
    if (name === "settings.agents")
      return Response.json({
        ok: true,
        result: { runtimes, defaults: agents, overrides: project },
      });
    const result =
      name === "settings.get"
        ? {
            herdrPlugin: runtimes?.some((runtime) => runtime.enabled && runtime.id === "herdr"),
            config: { port: 4780, herdr: { enabled: herdr }, launchers: DEFAULT_LAUNCHERS, agents },
          }
        : name === "project.list"
          ? [
              { id: "elsewhere", settings: { agents: {} } },
              { id: task.project_id, settings: { agents: project } },
            ]
          : name === "task.get"
            ? {
                ...task,
                project: {
                  ...task.project,
                  settings: { ...task.project.settings, agents: project },
                },
              }
            : name === "agent.resume"
              ? resume
              : name === "agent.start"
                ? await start
                : { id: "run-1" };
    const body =
      result !== null && typeof result === "object" && "refuse" in result
        ? { ok: false, error: { code: "conflict", message: result.refuse } }
        : { ok: true, result };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  return {
    agentCalls: () =>
      calls.filter((call) => call.name !== "agent.list" && /^(agent|herdr)\./.test(call.name)),
    taskCalls: () =>
      calls.filter((call) => call.name.startsWith("task.") && call.name !== "task.get"),
  };
}

function Harness({
  copy,
  taskId,
  seen,
  onStarted,
}: {
  copy: CopyText;
  taskId: string;
  seen: Seen;
  onStarted?: ((run: unknown) => void) | undefined;
}) {
  const agent = useLaunch(copy);
  const button = (launcher: LauncherId) => (
    <button
      type="button"
      onClick={() => {
        agent.launch(taskId, launcher, seen);
      }}
    >
      {launcher === "start" ? "Start" : "Continue task"}
    </button>
  );
  return (
    <>
      {button("start")}
      {button("continue")}
      <button
        type="button"
        onClick={() => {
          void agent.start(taskId, seen).then(onStarted, (error: unknown) => {
            onStarted?.(error);
          });
        }}
      >
        Start agent
      </button>
      {agent.managed ? (
        <button
          type="button"
          onClick={() => {
            agent.copy(taskId, "continue");
          }}
        >
          Copy prompt
        </button>
      ) : null}
      <span role="status">{agent.status}</span>
      <span role="alert">{agent.error}</span>
      {agent.dialog}
    </>
  );
}

interface Show {
  copy?: CopyText;
  /** The task as the human saw it; the building task by default. */
  task?: TaskDetail;
  /** What the human saw, when it is not `task` as the daemon has it. */
  seen?: Seen;
  onStarted?: (run: unknown) => void;
}

function show({ copy = () => Promise.resolve(), task = building, seen, onStarted }: Show = {}) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Harness
        copy={copy}
        taskId={task.id}
        seen={seen ?? { paused: task.status === "paused", stage: task.stage }}
        onStarted={onStarted}
      />
    </QueryClientProvider>,
  );
}

/** The build task paused in its gate, `validating`, a system stage. */
const gatePaused: TaskDetail = { ...building, stage: "validating", status: "paused" };
/** A refinement paused at the human's spec approval, a human stage after the first. */
const specPaused: TaskDetail = { ...fixtureTask("refine-spec"), status: "paused" };
/** A review paused in triage, the human stage between the reviewer and the posting agent. */
const triagePaused: TaskDetail = { ...fixtureTask("review-triage"), status: "paused" };
const buildingPaused: TaskDetail = { ...building, status: "paused" };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const piWorker: Agents = { "core/build": { runtime: { worker: { kind: "pi" } } } };
const t3Worker: Agents = { "core/build": { runtime: { worker: { kind: "t3" } } } };

describe("provider availability at launch", () => {
  const project: Agents = { "core/build": { runtime: { worker: { kind: "plugin/desk" } } } };
  const plugin: AgentRuntimeInfo = {
    id: "plugin/desk",
    pluginId: "desk",
    enabled: true,
    name: "Workbench",
    description: null,
    fields: [],
  };

  it("uses the provider's display name and preserves steering in copy mode if disabled before confirmation", async () => {
    const first = stubDaemon({ herdr: true, project, runtimes: [plugin] });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText(/Worker on Workbench/)).toBeTruthy();
    const disabled = stubDaemon({
      herdr: true,
      project,
      runtimes: [{ ...plugin, enabled: false }],
    });
    await confirmLaunch("Start agent", "Check imports.");
    const manual = within(await screen.findByRole("dialog", { name: /Copy prompt for/ }));
    expect(manual.getByText(/Workbench plugin is inactive/)).toBeTruthy();
    expect(manual.getByRole("link").getAttribute("href")).toBe("/plugins/desk");
    expect(await manual.findByDisplayValue("Check imports.")).toBeTruthy();
    expect([...first.agentCalls(), ...disabled.agentCalls()]).toEqual([]);
  });

  it("keeps an explicit herdr role launchable when unassigned roles use copy mode", async () => {
    const daemon = stubDaemon({
      herdr: false,
      project: { "core/build": { runtime: { worker: { kind: "herdr" } } } },
      runtimes: [{ ...plugin, id: "herdr", pluginId: "herdr", name: "herdr" }],
    });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await confirmLaunch("Start agent");
    await waitFor(() => {
      expect(daemon.agentCalls()).toEqual([
        { name: "agent.start", input: { id: building.id, launcher: "start" } },
      ]);
    });
  });
});

async function confirmLaunch(verb: "Start agent" | "Resume agent", steering = "") {
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByRole("textbox", { name: /Steering prompt/ }), {
    target: { value: steering },
  });
  fireEvent.click(dialog.getByRole("button", { name: verb }));
}

describe("useLaunch launch", () => {
  it("keeps the form busy through the task recheck and a slow start, sending exactly once", async () => {
    const settings = Promise.withResolvers<undefined>();
    const reply = Promise.withResolvers<StartAnswer>();
    const daemon = stubDaemon({ herdr: false, project: t3Worker, start: reply.promise });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    const modal = await screen.findByRole("dialog");
    const dialog = within(modal);
    expect(dialog.getByText(/^Worker on T3 Code/)).toBeTruthy();
    const request = window.fetch.bind(window);
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url === "/api/rpc/settings.get") await settings.promise;
      return request(url, init);
    });
    await confirmLaunch("Start agent", "Run tests first.");
    expect(dialog.getByRole("status").textContent).toContain("Keep this page open");
    expect(dialog.getByRole("textbox").hasAttribute("readonly")).toBe(true);
    expect(dialog.getByRole("button", { name: "Starting…" }).hasAttribute("disabled")).toBe(true);
    expect(dialog.getByRole("button", { name: "Close" }).hasAttribute("disabled")).toBe(true);
    expect(modal.dispatchEvent(new Event("cancel", { cancelable: true }))).toBe(false);
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
    const form = modal.querySelector("form");
    if (!form) throw new Error("Missing launch form");
    fireEvent.submit(form);
    expect(daemon.agentCalls()).toHaveLength(0);
    settings.resolve(undefined);
    await waitFor(() => {
      expect(daemon.agentCalls()).toHaveLength(1);
    });
    fireEvent.submit(form);
    expect(screen.getByRole("dialog")).toBe(modal);
    reply.resolve({ id: "run-1" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(daemon.agentCalls()).toEqual([
      {
        name: "agent.start",
        input: { id: building.id, launcher: "start", steering: "Run tests first." },
      },
    ]);
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
  });

  it.each(["Connect T3 Code in Settings → Agents.", "Choose a T3 Code model."])(
    "keeps the draft and links to this project's settings after a refusal: %s",
    async (refuse) => {
      stubDaemon({ herdr: false, project: t3Worker, start: { refuse } });
      show();
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
      await confirmLaunch("Start agent", "  Diagnose the parser.  ");
      const dialog = within(screen.getByRole("dialog"));
      expect(await dialog.findByText(refuse)).toBeTruthy();
      expect(screen.getAllByText(refuse)).toHaveLength(1);
      const field = dialog.getByRole<HTMLTextAreaElement>("textbox");
      expect(field.value).toBe("  Diagnose the parser.  ");
      expect(field.readOnly).toBe(false);
      expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
      const link = dialog.getByRole("link", { name: /Agent settings/ });
      expect(link.getAttribute("href")).toBe(`/settings/agents?project=${building.project_id}`);
      expect(link.getAttribute("target")).toBe("_blank");
      const retry = stubDaemon({ herdr: false, project: t3Worker });
      fireEvent.click(dialog.getByRole("button", { name: "Start agent" }));
      expect(await screen.findByText(`Agent started for ${building.id}.`)).toBeTruthy();
      expect(retry.agentCalls()).toEqual([
        {
          name: "agent.start",
          input: { id: building.id, launcher: "start", steering: "Diagnose the parser." },
        },
      ]);
    },
  );

  it("leaves an early request reachable in a second tab while the start is waiting", async () => {
    const reply = Promise.withResolvers<StartAnswer>();
    const blocked = runFixture({
      id: "run/1",
      taskId: building.id,
      projectId: building.project_id,
      runtime: "t3",
      state: "blocked",
    });
    stubDaemon({
      herdr: false,
      project: t3Worker,
      start: reply.promise,
      runs: [{ ...blocked, id: "old-reviewer", role: "reviewer" }, blocked],
    });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await confirmLaunch("Start agent", "Inspect only.");
    const link = await screen.findByRole("link", { name: /View request in Agents/ });
    expect(link.getAttribute("href")).toBe(`/agents?run=run%2F1&project=${building.project_id}`);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(screen.getByDisplayValue("Inspect only.")).toBeTruthy();
    reply.resolve({ id: blocked.id });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("requires another confirmation when the draft would go to a different runtime", async () => {
    stubDaemon({ herdr: false, project: t3Worker });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await screen.findByText(/^Worker on T3 Code/);
    const changed = stubDaemon({ herdr: false, project: piWorker });
    await confirmLaunch("Start agent", "Review dependencies.");
    expect(await screen.findByText(/The agent settings changed/)).toBeTruthy();
    expect(screen.getByText(/^Worker on Pi/)).toBeTruthy();
    expect(screen.getByDisplayValue("Review dependencies.")).toBeTruthy();
    expect(changed.agentCalls()).toEqual([]);
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Start agent" }),
    );
    expect(await screen.findByText(`Agent started for ${building.id}.`)).toBeTruthy();
    expect(changed.agentCalls()).toHaveLength(1);
  });

  it("keeps the copy field and steering if this role switches to manual before submit", async () => {
    stubDaemon({ herdr: false, project: t3Worker });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await screen.findByText(/^Worker on T3 Code/);
    const changed = stubDaemon({ herdr: false });
    await confirmLaunch("Start agent", "Review dependencies.");
    const manual = within(
      await screen.findByRole("dialog", { name: `Copy prompt for ${building.id}` }),
    );
    expect(await manual.findByDisplayValue("Review dependencies.")).toBeTruthy();
    expect(manual.getByText(COPY_LAUNCH_SENTENCE)).toBeTruthy();
    expect(changed.agentCalls()).toEqual([]);
  });

  it("starts the agent in herdr through agent.start while herdr is on and no runtime is set", async () => {
    const daemon = stubDaemon({ herdr: true });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await screen.findByRole("dialog");
    expect(daemon.agentCalls()).toEqual([]);
    await confirmLaunch("Start agent", "  Check the parser.  ");
    expect(await screen.findByText(`Agent started for ${building.id}.`)).toBeTruthy();
    expect(daemon.agentCalls()).toEqual([
      {
        name: "agent.start",
        input: { id: building.id, launcher: "start", steering: "Check the parser." },
      },
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("starts a headless agent with herdr off when the role has a runtime", async () => {
    const daemon = stubDaemon({ herdr: false, agents: piWorker });
    show();
    expect(await screen.findByRole("button", { name: "Copy prompt" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await confirmLaunch("Start agent", "   ");
    expect(await screen.findByText(`Agent started for ${building.id}.`)).toBeTruthy();
    expect(daemon.agentCalls()).toEqual([
      { name: "agent.start", input: { id: building.id, launcher: "start" } },
    ]);
  });

  it("gives the copy field with herdr off and no runtime for the role, and starts nothing", async () => {
    const reviewerOnly: Agents = { "core/build": { runtime: { reviewer: { kind: "acp" } } } };
    const daemon = stubDaemon({ herdr: false, agents: reviewerOnly });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    const dialog = await screen.findByRole("dialog", { name: `Copy prompt for ${building.id}` });
    expect(within(dialog).getByText(COPY_LAUNCH_SENTENCE)).toBeTruthy();
    expect(await within(dialog).findByText(`/fctry:start ${building.id}`)).toBeTruthy();
    expect(daemon.agentCalls()).toEqual([]);
  });

  it("follows the project's runtime over the one for all projects", async () => {
    const daemon = stubDaemon({
      herdr: false,
      project: { "core/build": { runtime: { worker: { kind: "acp" } } } },
    });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await confirmLaunch("Start agent");
    expect(await screen.findByText(`Agent started for ${building.id}.`)).toBeTruthy();
    expect(daemon.agentCalls().map((call) => call.name)).toEqual(["agent.start"]);
  });

  it("resumes a paused task in the stage it was seen in and starts the continue launcher for a stale one", async () => {
    const daemon = stubDaemon({ herdr: false, agents: piWorker, task: buildingPaused });
    show({ task: buildingPaused });
    fireEvent.click(screen.getByRole("button", { name: "Continue task" }));
    await confirmLaunch("Resume agent", "Run tests.");
    expect(await screen.findByText(`Agent resumed for ${building.id}.`)).toBeTruthy();
    expect(daemon.agentCalls()).toEqual([
      {
        name: "agent.resume",
        input: { id: building.id, pausedStage: "building", steering: "Run tests." },
      },
    ]);

    cleanup();
    const stale = stubDaemon({ herdr: false, agents: piWorker });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Continue task" }));
    await confirmLaunch("Resume agent");
    expect(await screen.findByText(`Agent resumed for ${building.id}.`)).toBeTruthy();
    expect(stale.agentCalls()).toEqual([
      { name: "agent.start", input: { id: building.id, launcher: "continue" } },
    ]);
  });

  it("refuses a Needs you action if the task is paused again in a different stage", async () => {
    const daemon = stubDaemon({ herdr: false, agents: piWorker, task: buildingPaused });
    show({ task: buildingPaused, seen: { paused: true, stage: "validating" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue task" }));
    expect(await screen.findByText(/in Building now, so it was not continued/)).toBeTruthy();
    expect(daemon.agentCalls()).toEqual([]);
  });

  it("reads the role from the task's stage: a reviewer runtime starts reviewing, not ready", async () => {
    const reviewer: Agents = { "core/build": { runtime: { reviewer: { kind: "pi" } } } };
    const reviewingTask = { ...building, stage: "reviewing" };
    const reviewing = stubDaemon({ herdr: false, agents: reviewer, task: reviewingTask });
    show({ task: reviewingTask });
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await confirmLaunch("Start agent");
    expect(await screen.findByText(`Agent started for ${building.id}.`)).toBeTruthy();
    expect(reviewing.agentCalls().map((call) => call.name)).toEqual(["agent.start"]);

    cleanup();
    // From the human first stage the task goes to `building`, a worker stage.
    const readyTask = { ...building, stage: "ready" };
    const ready = stubDaemon({ herdr: false, agents: reviewer, task: readyTask });
    show({ task: readyTask });
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(
      await screen.findByRole("dialog", { name: `Copy prompt for ${building.id}` }),
    ).toBeTruthy();
    expect(ready.agentCalls()).toEqual([]);
  });
});

describe("useLaunch on a task that changed since the human saw it", () => {
  it("does not launch or copy when a run appeared after the task was displayed", async () => {
    const daemon = stubDaemon({
      herdr: false,
      task: { ...building, agent: { label: "Worker", harness: "pi", runId: "live" } },
    });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(
      await screen.findByText(`Task ${building.id} already has an agent. Open it in Agents.`),
    ).toBeTruthy();
    expect(daemon.agentCalls()).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not continue a task that is no longer paused, nor start it instead", async () => {
    const daemon = stubDaemon({ herdr: false, agents: piWorker });
    show({ seen: { paused: true, stage: "building" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue task" }));
    expect(
      await screen.findByText(
        `Task ${building.id} is no longer paused, so it was not continued. Check its current stage.`,
      ),
    ).toBeTruthy();
    expect(daemon.agentCalls()).toEqual([]);
    expect(daemon.taskCalls()).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not continue a task paused in another stage than the one shown", async () => {
    const elsewhere = { ...buildingPaused, stage: "reviewing" };
    const daemon = stubDaemon({ herdr: true, task: elsewhere });
    show({ seen: { paused: true, stage: "building" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue task" }));
    expect(
      await screen.findByText(
        `Task ${building.id} is in Reviewing now, so it was not continued. Check its current stage.`,
      ),
    ).toBeTruthy();
    expect(daemon.agentCalls()).toEqual([]);
  });

  it("starts no agent for a task paused since its Start was shown, and opens no copy field", async () => {
    const daemon = stubDaemon({ herdr: false, task: buildingPaused });
    const started = vi.fn();
    show({ seen: { paused: false, stage: "building" }, onStarted: started });
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }));
    expect(
      await screen.findByText(
        `Task ${building.id} was paused meanwhile, so no agent started. Continue the task instead.`,
      ),
    ).toBeTruthy();
    expect(started).toHaveBeenCalledTimes(1);
    expect(daemon.agentCalls()).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the daemon's refusal when the task changed after it was read, and starts nothing else", async () => {
    const refusal = `Task ${building.id} is no longer paused in building.`;
    const daemon = stubDaemon({
      herdr: false,
      agents: piWorker,
      task: buildingPaused,
      resume: { refuse: refusal },
    });
    show({ task: buildingPaused });
    fireEvent.click(screen.getByRole("button", { name: "Continue task" }));
    await confirmLaunch("Resume agent", "Keep the branch.");
    const dialog = within(screen.getByRole("dialog"));
    expect(await dialog.findByText(refusal)).toBeTruthy();
    expect(dialog.getByDisplayValue("Keep the branch.")).toBeTruthy();
    expect(dialog.queryByRole("link")).toBeNull();
    expect(daemon.agentCalls()).toEqual([
      {
        name: "agent.resume",
        input: { id: building.id, pausedStage: "building", steering: "Keep the branch." },
      },
    ]);
    expect(screen.getByRole("status").textContent).toBe("");
  });
});

describe("useLaunch on a task paused in a stage no agent works", () => {
  it("continues its gate, spec approval or triage through agent.resume, with or without a runtime", async () => {
    for (const task of [gatePaused, specPaused, triagePaused]) {
      for (const daemon of [
        { herdr: true },
        { herdr: false, agents: piWorker },
        { herdr: false },
      ]) {
        const calls = stubDaemon({ ...daemon, task, resume: null });
        show({ task });
        fireEvent.click(screen.getByRole("button", { name: "Continue task" }));
        expect(await screen.findByText(`Task ${task.id} continued.`)).toBeTruthy();
        expect(calls.agentCalls()).toEqual([
          { name: "agent.resume", input: { id: task.id, pausedStage: task.stage } },
        ]);
        expect(calls.taskCalls()).toEqual([]);
        expect(screen.queryByRole("dialog")).toBeNull();
        cleanup();
        vi.unstubAllGlobals();
      }
    }
  });

  it("continues it from Start agent of the Agents page and resolves without a run", async () => {
    const calls = stubDaemon({ herdr: false, task: specPaused, resume: null });
    const started = vi.fn();
    show({ task: specPaused, onStarted: started });
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }));
    await vi.waitFor(() => {
      expect(started).toHaveBeenCalledWith(null);
    });
    expect(calls.agentCalls()).toEqual([
      { name: "agent.resume", input: { id: specPaused.id, pausedStage: "spec" } },
    ]);
    expect(calls.taskCalls()).toEqual([]);
  });
});

describe("useLaunch start", () => {
  it("starts with the launcher agent.start picks and resolves with the run", async () => {
    const daemon = stubDaemon({ herdr: false, agents: piWorker });
    const started = vi.fn();
    show({ onStarted: started });
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }));
    await vi.waitFor(() => {
      expect(started).toHaveBeenCalledWith({ id: "run-1" });
    });
    expect(daemon.agentCalls()).toEqual([{ name: "agent.start", input: { id: building.id } }]);
  });

  it("resumes a paused task through agent.resume in the stage it was seen in", async () => {
    const daemon = stubDaemon({ herdr: false, agents: piWorker, task: buildingPaused });
    const started = vi.fn();
    show({ task: buildingPaused, onStarted: started });
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }));
    await vi.waitFor(() => {
      expect(started).toHaveBeenCalledWith({ id: "run-1" });
    });
    expect(daemon.agentCalls()).toEqual([
      { name: "agent.resume", input: { id: building.id, pausedStage: "building" } },
    ]);
  });

  it("opens the copy field instead of starting where the role has no runtime, active or paused", async () => {
    for (const [task, prompt] of [
      [{ ...building, stage: "reviewing" }, `/fctry:start ${building.id} reviewer`],
      [buildingPaused, `/fctry:continue ${building.id}`],
    ] as const) {
      const daemon = stubDaemon({ herdr: false, task });
      const started = vi.fn();
      show({ task, onStarted: started });
      fireEvent.click(screen.getByRole("button", { name: "Start agent" }));
      const dialog = await screen.findByRole("dialog", { name: `Copy prompt for ${building.id}` });
      expect(within(dialog).getByText(COPY_LAUNCH_SENTENCE)).toBeTruthy();
      expect(await within(dialog).findByText(prompt)).toBeTruthy();
      await vi.waitFor(() => {
        expect(started).toHaveBeenCalledWith(null);
      });
      expect(daemon.agentCalls()).toEqual([]);
      cleanup();
      vi.unstubAllGlobals();
    }
  });
});

describe("useLaunch copy", () => {
  it("with a runtime puts the launcher's prompt on the clipboard and starts no agent", async () => {
    const daemon = stubDaemon({ herdr: true });
    const copy = vi.fn<CopyText>(() => Promise.resolve());
    show({ copy });
    fireEvent.click(await screen.findByRole("button", { name: "Copy prompt" }));
    expect(await screen.findByText("Prompt of Continue copied.")).toBeTruthy();
    expect(copy).toHaveBeenCalledWith(`/fctry:continue ${building.id}`);
    expect(daemon.agentCalls()).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the prompt and the working directory when the clipboard refuses it", async () => {
    stubDaemon({ herdr: true });
    show({ copy: () => Promise.reject(new Error("denied")) });
    fireEvent.click(await screen.findByRole("button", { name: "Copy prompt" }));
    const dialog = await screen.findByRole("dialog", { name: `Copy prompt for ${building.id}` });
    expect(await within(dialog).findByText(`/fctry:continue ${building.id}`)).toBeTruthy();
    expect(within(dialog).getByText(building.worktree_path ?? "")).toBeTruthy();
  });
});
