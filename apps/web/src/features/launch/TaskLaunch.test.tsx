import { DEFAULT_LAUNCHERS, type Agents, type Card } from "@fctry/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CardFrame } from "../cards/CardFrame.tsx";
import { FIXTURE_NOW, makeCard } from "../cards/fixtures.ts";
import { DETAIL_FIXTURES } from "../detail/fixtures.ts";
import { useLaunchControls } from "./TaskLaunch.tsx";

const building = { title: "t", process: "core/build", stage: "building", card: "working" };
/** In a project whose workers run in Pi, and in one without any runtime. */
const headless = makeCard({ ...building, id: "B-1", projectId: "pi-project" });
const copyOnly = makeCard({ ...building, id: "B-2", projectId: "plain" });
const running = makeCard({
  ...building,
  id: "B-3",
  projectId: "pi-project",
  agent: { label: "pi", harness: "pi", state: "working", herdrName: null, runId: "run-3" },
  agentAttached: true,
});

const piWorker: Agents = { "core/build": { runtime: { worker: { kind: "pi" } } } };

function stubDaemon(herdr = false) {
  const calls: { name: string; input: unknown }[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const name = url.replace("/api/rpc/", "");
    calls.push({ name, input: JSON.parse(init.body as string) });
    const results: Record<string, unknown> = {
      "settings.get": {
        config: {
          port: 4780,
          herdr: { enabled: herdr },
          launchers: DEFAULT_LAUNCHERS,
          agents: {},
        },
      },
      "project.list": [
        { id: "pi-project", settings: { agents: piWorker } },
        { id: "plain", settings: { agents: {} } },
      ],
    };
    return Promise.resolve(
      new Response(JSON.stringify({ ok: true, result: results[name] ?? { id: "run-1" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  });
  return calls;
}

function Board({ cards }: { cards: readonly Card[] }) {
  const controls = useLaunchControls();
  return (
    <>
      {cards.map((card) => (
        <section key={card.id} aria-label={card.id}>
          <CardFrame
            card={card}
            stage={{ id: card.stage, title: "Building", driver: "agent" }}
            area="build"
            now={FIXTURE_NOW}
            showProject={false}
            launch={controls.card(card, "agent")}
          />
        </section>
      ))}
    </>
  );
}

function show(cards: readonly Card[]) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Board cards={cards} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useLaunchControls on cards", () => {
  it("starts a headless agent where the project's role has a runtime and gives the copy field elsewhere", async () => {
    const calls = stubDaemon();
    show([headless, copyOnly]);

    const piCard = within(await screen.findByRole("region", { name: "B-1" }));
    fireEvent.click(await piCard.findByRole("button", { name: "Start agent" }));
    const menu = piCard.getByRole("list", { name: "Launchers for B-1" });
    fireEvent.change(within(menu).getByRole("textbox", { name: /Steering prompt/ }), {
      target: { value: "  Diagnose first.  " },
    });
    fireEvent.click(within(menu).getByRole("button", { name: "Start" }));
    await vi.waitFor(() => {
      expect(calls.filter((call) => call.name.startsWith("agent."))).toEqual([
        {
          name: "agent.start",
          input: { id: "B-1", launcher: "start", steering: "Diagnose first." },
        },
      ]);
    });

    const plainCard = within(screen.getByRole("region", { name: "B-2" }));
    fireEvent.click(plainCard.getByRole("button", { name: "Start agent" }));
    expect(plainCard.queryByRole("list", { name: "Launchers for B-2" })).toBeNull();
    expect(await screen.findByRole("dialog", { name: "Copy prompt for B-2" })).toBeTruthy();
    expect(calls.filter((call) => call.name.startsWith("agent."))).toHaveLength(1);
  });

  it("does not start the project's worker when a reviewer stage has no runtime", async () => {
    const calls = stubDaemon();
    show([{ ...headless, stage: "reviewing", agentRole: "reviewer" }]);
    fireEvent.click(await screen.findByRole("button", { name: "Start agent" }));
    expect(await screen.findByRole("dialog", { name: "Copy prompt for B-1" })).toBeTruthy();
    expect(calls.some((call) => call.name === "agent.start")).toBe(false);
  });

  it("links a card with a live headless run to the run in its own project's Agents page", async () => {
    stubDaemon();
    show([running]);
    const card = within(screen.getByRole("region", { name: "B-3" }));
    const link = await card.findByRole("link", { name: /Working.*Open in Agents/ });
    // The project travels with the link, so a different project filter cannot hide the run.
    expect(link.getAttribute("href")).toBe("/agents?run=run-3&project=pi-project");
    expect(card.queryByRole("button", { name: "Start agent" })).toBeNull();
  });

  it("keeps the run link beside terminal focus, including during a resume", async () => {
    const calls = stubDaemon(true);
    show([
      {
        ...running,
        status: "paused",
        agent: {
          label: "Worker",
          harness: "claude",
          herdrName: "fctry-b-3",
          state: "unknown",
          runId: "run-3",
          run: { role: "worker", runtime: "herdr", approval: false },
        },
      },
    ]);
    fireEvent.click(await screen.findByRole("button", { name: "Show terminal" }));
    await vi.waitFor(() => {
      expect(calls).toContainEqual({ name: "herdr.focus", input: { id: "B-3", runId: "run-3" } });
    });
    const link = screen.getByRole("link", { name: /State unknown.*Open in Agents/ });
    expect(link.getAttribute("href")).toBe("/agents?run=run-3&project=pi-project");
  });
});

describe("useLaunchControls on the detail page", () => {
  const fixture = DETAIL_FIXTURES.find(
    (entry) => entry.task.status === "active" && entry.task.stage === "building",
  );
  if (fixture === undefined) throw new Error("no active building fixture");
  const task = fixture.task;

  function Detail({ terminal = false }: { terminal?: boolean }) {
    const controls = useLaunchControls();
    return (
      <>
        {controls.detail({
          ...task,
          agent: {
            label: "Worker",
            harness: "claude",
            runId: "run-9",
            ...(terminal ? { herdrName: "fctry-b-1" } : {}),
            run: { runtime: terminal ? "herdr" : "acp", role: "worker", approval: !terminal },
          },
        })}
        <section aria-label="Other task">{controls.card(headless, "agent")}</section>
      </>
    );
  }

  it("replaces start with the pending approval even after launch settings load", async () => {
    stubDaemon();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Detail />
      </QueryClientProvider>,
    );
    const other = within(screen.getByRole("region", { name: "Other task" }));
    await other.findByRole("button", { name: "Start agent" });
    expect(screen.getAllByRole("button", { name: "Start agent" })).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Answer in Agents" }).getAttribute("href")).toBe(
      `/agents?run=run-9&project=${encodeURIComponent(task.project_id)}`,
    );
  });

  it("offers no start beside an attached session, as on the task's card", async () => {
    function Attached({ agentAttached }: { agentAttached: boolean }) {
      const controls = useLaunchControls();
      return (
        <>
          <section aria-label="Header">
            {controls.detail({ ...task, agent: null, agentAttached })}
          </section>
          <section aria-label="Other task">{controls.card(headless, "agent")}</section>
        </>
      );
    }
    for (const agentAttached of [false, true]) {
      stubDaemon();
      render(
        <QueryClientProvider client={new QueryClient()}>
          <Attached agentAttached={agentAttached} />
        </QueryClientProvider>,
      );
      // The other card's control shows that the launch settings have loaded.
      const other = within(screen.getByRole("region", { name: "Other task" }));
      await other.findByRole("button", { name: "Start agent" });
      const header = within(screen.getByRole("region", { name: "Header" }));
      expect(header.queryAllByRole("button", { name: "Start agent" })).toHaveLength(
        agentAttached ? 0 : 1,
      );
      cleanup();
    }
  });

  it("can still focus the exact herdr terminal without offering another start", async () => {
    const calls = stubDaemon(true);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Detail terminal />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Show terminal" }));
    await vi.waitFor(() => {
      expect(calls).toContainEqual({ name: "herdr.focus", input: { id: task.id, runId: "run-9" } });
    });
    expect(screen.getByRole("link", { name: "Open in Agents" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Start agent" })).toHaveLength(1);
  });
});
