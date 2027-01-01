import type {
  Board,
  EventDataMap,
  EventType,
  FactoryEvent,
  GateCheckState,
  GateRun,
  GateView,
  TaskDetail,
} from "@fctry/core";
import { QueryClient, type QueryKey } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EVENTS_REOPENED,
  FACTORY_EVENT,
  applyEvent,
  followEvents,
  invalidationKeys,
} from "./events.ts";
import { fakeLocks, settle } from "./fixtures.ts";

function event<T extends EventType>(
  type: T,
  data: EventDataMap[T],
  taskId: string | null = "B-3",
): FactoryEvent<T> {
  return {
    id: 7,
    ts: "2026-12-09T10:00:00.000Z",
    projectId: "aletha",
    taskId,
    type,
    actor: "system",
    data,
  } as FactoryEvent<T>;
}

function check(id: string, status: GateCheckState["status"]): GateCheckState {
  return { id, status, lines: [], fix: null, reason: null, durationMs: null };
}

function run(id: string, checks: GateCheckState[]): GateRun {
  return {
    id,
    taskId: "B-3",
    trigger: "stage",
    startedAt: "2026-12-09T09:59:00.000Z",
    finishedAt: null,
    changeKey: "k1",
    head: "abc",
    configSha: null,
    green: null,
    checks,
    report: null,
  };
}

/** A client holding `data` under each key, every query fresh. */
function clientWith(entries: [QueryKey, unknown][]): QueryClient {
  const client = new QueryClient();
  for (const [key, data] of entries) client.setQueryData(key, data);
  return client;
}

function stale(client: QueryClient, key: QueryKey): boolean {
  return client.getQueryState(key)?.isInvalidated ?? false;
}

describe("invalidationKeys", () => {
  it("refreshes the task, its decisions and Needs you when a question arrives or is answered", () => {
    for (const change of [
      event("decision.asked", { decisionId: "q1", question: "How many retries?" }),
      event("decision.answered", { decisionId: "q1" }),
      event("decision.added", { decisionId: "q2", kind: "decision" }),
    ]) {
      expect(invalidationKeys(change)).toEqual(
        expect.arrayContaining([
          ["task.get", { id: "B-3" }],
          ["decision.list", { id: "B-3" }],
          ["board.get"],
          ["dashboard.get"],
        ]),
      );
    }
  });

  it("marks the boards, Home, the task and the tab the event changes", () => {
    const keys = invalidationKeys(
      event("review.submitted", {
        reviewId: "r1",
        round: 1,
        verdict: "changes-requested",
        sessionId: "s1",
      }),
    );
    expect(keys).toEqual([
      ["board.get"],
      ["dashboard.get"],
      ["task.get", { id: "B-3" }],
      ["task.events", { id: "B-3" }],
      ["review.get", { id: "B-3" }],
      ["stats.get"],
    ]);
  });

  it("leaves a live gate check to the patch", () => {
    expect(
      invalidationKeys(event("gate.check_finished", { runId: "g1", check: check("lint", "pass") })),
    ).toEqual([]);
  });

  it("refreshes a plugin's page and every task when a plugin loads", () => {
    const keys = invalidationKeys(
      event("plugin.loaded", { pluginId: "dependabot", version: "0.1.0" }, null),
    );
    expect(keys).toContainEqual(["plugin.get", { id: "dependabot" }]);
    expect(keys).toContainEqual(["settings.agents"]);
    expect(keys).toContainEqual(["settings.get"]);
    expect(keys).toContainEqual(["task.list"]);
    expect(keys).toContainEqual(["task.get"]);
    expect(keys).toContainEqual(["plugin.list"]);
  });

  it("refreshes the improve reads on corrections and errors, not the boards", () => {
    expect(
      invalidationKeys(
        event("correction.added", { correctionId: "c1", class: "unclassified", source: "x" }),
      ),
    ).toEqual([["correction.list"], ["correction.report"]]);
    expect(
      invalidationKeys(event("error.reported", { errorId: "e1", source: "gate", message: "m" })),
    ).toEqual([["error.list"], ["dashboard.get"]]);
  });
});

describe("applyEvent", () => {
  it("invalidates the queries of the event's task only", () => {
    const client = clientWith([
      [["task.get", { id: "B-3" }], {}],
      [["task.get", { id: "B-4" }], {}],
      [["gate.get", { id: "B-3" }], {}],
      [["gate.get", { id: "B-3", run: "g0" }], {}],
      [["gate.get", { id: "B-4" }], {}],
      [["review.get", { id: "B-3" }], {}],
      [["board.get", { area: "build" }], {}],
      [["dashboard.get", {}], {}],
    ]);
    applyEvent(client, event("gate.finished", { runId: "g1", green: false, failed: ["lint"] }));

    expect(stale(client, ["task.get", { id: "B-3" }])).toBe(true);
    expect(stale(client, ["gate.get", { id: "B-3" }])).toBe(true);
    expect(stale(client, ["gate.get", { id: "B-3", run: "g0" }])).toBe(true);
    expect(stale(client, ["board.get", { area: "build" }])).toBe(true);
    expect(stale(client, ["dashboard.get", {}])).toBe(true);
    expect(stale(client, ["task.get", { id: "B-4" }])).toBe(false);
    expect(stale(client, ["gate.get", { id: "B-4" }])).toBe(false);
    expect(stale(client, ["review.get", { id: "B-3" }])).toBe(false);
  });

  it("refreshes every run list and only the open log of the event's task on agent changes", () => {
    const client = clientWith([
      [["agent.list", { project: "aletha" }], []],
      [["agent.list", {}], []],
      [["agent.inspect", { id: "B-3", runId: "run-1" }], {}],
      [["agent.inspect", { id: "B-4", runId: "run-2" }], {}],
    ]);
    applyEvent(client, event("agent.state_changed", { name: "B-3", from: "working", to: "idle" }));

    expect(stale(client, ["agent.list", { project: "aletha" }])).toBe(true);
    expect(stale(client, ["agent.list", {}])).toBe(true);
    expect(stale(client, ["agent.inspect", { id: "B-3", runId: "run-1" }])).toBe(true);
    expect(stale(client, ["agent.inspect", { id: "B-4", runId: "run-2" }])).toBe(false);
  });

  it("refreshes the run lists and the task's open runs when an idle agent switches model", () => {
    const client = clientWith([
      [["agent.list", {}], []],
      [["agent.inspect", { id: "B-3", runId: "run-1" }], {}],
      [["agent.inspect", { id: "B-4", runId: "run-2" }], {}],
    ]);
    applyEvent(
      client,
      event("agent.model_changed", { name: "B-3", runId: "run-1", model: "opus", effort: null }),
    );

    expect(stale(client, ["agent.list", {}])).toBe(true);
    expect(stale(client, ["agent.inspect", { id: "B-3", runId: "run-1" }])).toBe(true);
    expect(stale(client, ["agent.inspect", { id: "B-4", runId: "run-2" }])).toBe(false);
  });

  it("patches the lamps of the running gate in place on gate.check_finished", () => {
    const live = run("g1", [check("lint", "run"), check("test", "wait"), check("proofs", "wait")]);
    const earlier = run("g0", [check("lint", "pass")]);
    const view: GateView = { run: live, history: [] };
    const task = { id: "B-3", gate: live } as unknown as TaskDetail;
    const other = { id: "B-4", gate: earlier } as unknown as TaskDetail;
    const board = {
      columns: [
        {
          stage: { id: "validating" },
          cards: [
            {
              id: "B-3",
              gate: {
                runId: "g1",
                green: null,
                failed: [],
                running: "lint",
                lamps: [
                  { id: "lint", state: "run" },
                  { id: "test", state: "wait" },
                  { id: "proofs", state: "wait" },
                ],
                finishedAt: null,
              },
            },
          ],
        },
      ],
    } as unknown as Board;
    const client = clientWith([
      [["gate.get", { id: "B-3" }], view],
      [["gate.get", { id: "B-3", run: "g0" }], { run: earlier, history: [] }],
      [["task.get", { id: "B-3" }], task],
      [["task.get", { id: "B-4" }], other],
      [["board.get", { area: "build" }], board],
    ]);

    const failed: GateCheckState = {
      id: "lint",
      status: "fail",
      lines: ["src/a.ts: 1 problem"],
      fix: "pnpm lint --fix",
      reason: null,
      durationMs: 1200,
    };
    applyEvent(client, event("gate.check_finished", { runId: "g1", check: failed }));

    const patched = client.getQueryData<GateView>(["gate.get", { id: "B-3" }]);
    expect(patched?.run?.checks).toEqual([failed, check("test", "run"), check("proofs", "wait")]);
    expect(client.getQueryData<TaskDetail>(["task.get", { id: "B-3" }])?.gate?.checks).toEqual(
      patched?.run?.checks,
    );
    // Another run's caches keep their lamps.
    expect(
      client.getQueryData<GateView>(["gate.get", { id: "B-3", run: "g0" }])?.run?.checks,
    ).toEqual([check("lint", "pass")]);
    expect(client.getQueryData<TaskDetail>(["task.get", { id: "B-4" }])?.gate).toBe(earlier);

    const card = client.getQueryData<Board>(["board.get", { area: "build" }])?.columns[0]?.cards[0];
    expect(card?.gate).toMatchObject({
      running: "test",
      failed: ["lint"],
      lamps: [
        { id: "lint", state: "fail" },
        { id: "test", state: "run" },
        { id: "proofs", state: "wait" },
      ],
    });
    // Nothing was refetched for it.
    expect(stale(client, ["task.get", { id: "B-3" }])).toBe(false);
    expect(stale(client, ["board.get", { area: "build" }])).toBe(false);
  });

  it("marks no check running after the last one finishes", () => {
    const live = run("g1", [check("lint", "pass"), check("proofs", "run")]);
    const client = clientWith([[["gate.get", { id: "B-3" }], { run: live, history: [] }]]);
    applyEvent(
      client,
      event("gate.check_finished", { runId: "g1", check: check("proofs", "skip") }),
    );
    expect(client.getQueryData<GateView>(["gate.get", { id: "B-3" }])?.run?.checks).toEqual([
      check("lint", "pass"),
      check("proofs", "skip"),
    ]);
  });
});

/** An `EventSource` that records its URL and whether it was closed. */
class FakeEventSource extends EventTarget {
  static readonly CLOSED = 2;
  static readonly all: FakeEventSource[] = [];
  readyState = 1;
  onmessage: ((message: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  readonly url: string;
  constructor(url: string) {
    super();
    this.url = url;
    FakeEventSource.all.push(this);
  }
  close(): void {
    this.readyState = FakeEventSource.CLOSED;
  }
  cursor(id: number): void {
    this.dispatchEvent(new MessageEvent("cursor", { data: String(id) }));
  }
  send(sent: FactoryEvent): void {
    this.onmessage?.({ data: JSON.stringify(sent) });
  }
  /** Closed for good, as when the daemon restarts. */
  fail(): void {
    this.readyState = FakeEventSource.CLOSED;
    this.onerror?.();
  }
}

/** A `BroadcastChannel`: delivers a copy to the other open channels of its name, later. */
class FakeChannel {
  static readonly open = new Set<FakeChannel>();
  onmessage: ((message: { data: unknown }) => void) | null = null;
  readonly name: string;
  constructor(name: string) {
    this.name = name;
    FakeChannel.open.add(this);
  }
  postMessage(data: unknown): void {
    for (const other of FakeChannel.open) {
      if (other === this || other.name !== this.name) continue;
      const copy = structuredClone(data);
      queueMicrotask(() => {
        if (FakeChannel.open.has(other)) other.onmessage?.({ data: copy });
      });
    }
  }
  close(): void {
    FakeChannel.open.delete(this);
  }
}

/**
 * One origin: its window (shared by the tabs of a test), streams, channels and Web Locks.
 * Returns the window and the count of each window event type it saw.
 */
function stubOrigin({ locks = true, channel = true } = {}) {
  const page = Object.assign(new EventTarget(), { setTimeout: globalThis.setTimeout });
  const seen = new Map<string, number>();
  for (const type of [FACTORY_EVENT, EVENTS_REOPENED]) {
    page.addEventListener(type, () => seen.set(type, (seen.get(type) ?? 0) + 1));
  }
  vi.stubGlobal("window", page);
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("BroadcastChannel", channel ? FakeChannel : undefined);
  vi.stubGlobal("navigator", { locks: locks ? fakeLocks() : undefined });
  return { page, seen: (type: string) => seen.get(type) ?? 0 };
}

const live = () =>
  FakeEventSource.all.filter((source) => source.readyState !== FakeEventSource.CLOSED);
const urls = () => live().map((source) => source.url);
const note = (id: number): FactoryEvent => ({ ...event("task.note", { text: "hello" }), id });

function pageEvent(type: "pagehide" | "pageshow", persisted: boolean): Event {
  const sent = new Event(type);
  Object.defineProperty(sent, "persisted", { value: persisted });
  return sent;
}

describe("followEvents", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    FakeEventSource.all.length = 0;
    FakeChannel.open.clear();
  });

  it("opens one stream for all tabs, gives each tab each event once and hands it over after the last id", async () => {
    const { seen } = stubOrigin();
    const other = new QueryClient();
    const invalidated = vi.spyOn(other, "invalidateQueries");
    const stopFirst = followEvents(new QueryClient());
    const stopSecond = followEvents(other);
    await settle();
    expect(urls()).toEqual(["/api/events"]);

    live()[0]?.send(note(7));
    await settle();
    expect(invalidated).toHaveBeenCalledWith({ queryKey: ["board.get"] });
    // One per tab.
    expect(seen(FACTORY_EVENT)).toBe(2);

    stopFirst();
    await settle();
    expect(urls()).toEqual(["/api/events?since=7"]);
    live()[0]?.send(note(8));
    await settle();
    expect(seen(FACTORY_EVENT)).toBe(3);
    stopSecond();
    await settle();
    expect(live()).toEqual([]);
  });

  it("lets a tab that joins before any event resume after the stream's cursor", async () => {
    stubOrigin();
    const stopFirst = followEvents(new QueryClient());
    await settle();
    live()[0]?.cursor(3);
    const stopSecond = followEvents(new QueryClient());
    await settle();
    expect(urls()).toEqual(["/api/events"]);

    stopFirst();
    await settle();
    expect(urls()).toEqual(["/api/events?since=3"]);
    stopSecond();
  });

  it("applies a late relay of an event the tab already has only once", async () => {
    const { seen } = stubOrigin();
    const stopFirst = followEvents(new QueryClient());
    const stopSecond = followEvents(new QueryClient());
    await settle();
    live()[0]?.send(note(7));
    await settle();
    expect(seen(FACTORY_EVENT)).toBe(2);

    // The previous holder's relay arriving after the new holder replayed the same event.
    const previous = new FakeChannel("fctry-events");
    previous.postMessage({ type: "event", event: note(7) });
    await settle();
    expect(seen(FACTORY_EVENT)).toBe(2);
    previous.postMessage({ type: "event", event: note(8) });
    await settle();
    expect(seen(FACTORY_EVENT)).toBe(3);
    stopFirst();
    stopSecond();
  });

  it("reopens a stream closed for good after the last id and tells every tab", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { seen } = stubOrigin();
    const other = new QueryClient();
    const invalidated = vi.spyOn(other, "invalidateQueries");
    const stopFirst = followEvents(new QueryClient());
    const stopSecond = followEvents(other);
    await settle();
    live()[0]?.send(note(7));
    await settle();
    invalidated.mockClear();

    live()[0]?.fail();
    vi.advanceTimersByTime(2000);
    await settle();
    expect(urls()).toEqual(["/api/events?since=7"]);
    expect(seen(EVENTS_REOPENED)).toBe(2);
    // The last id is known, so nothing is read again.
    expect(invalidated).not.toHaveBeenCalledWith();
    stopFirst();
    stopSecond();
  });

  it("takes a lower cursor (another store behind the origin) over in every tab", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { seen } = stubOrigin();
    const first = new QueryClient();
    const second = new QueryClient();
    const stopFirst = followEvents(first);
    const stopSecond = followEvents(second);
    await settle();
    const key = ["project.list", {}];
    first.setQueryData(key, ["old project"]);
    second.setQueryData(key, ["old project"]);
    live()[0]?.send(note(7));
    live()[0]?.fail();
    vi.advanceTimersByTime(2000);
    await settle();

    expect(second.getQueryData(key)).toEqual(["old project"]);
    live()[0]?.cursor(2);
    await settle();
    expect(first.getQueryData(key)).toBeUndefined();
    expect(second.getQueryData(key)).toBeUndefined();
    live()[0]?.send(note(3));
    await settle();
    // Event 7 and event 3, in both tabs.
    expect(seen(FACTORY_EVENT)).toBe(4);
    stopFirst();
    await settle();
    expect(urls()).toEqual(["/api/events?since=3"]);
    stopSecond();
  });

  it("opens nothing when the holder leaves while it waits to reopen", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    stubOrigin();
    const stopFirst = followEvents(new QueryClient());
    const stopSecond = followEvents(new QueryClient());
    await settle();
    const first = live()[0];
    first?.fail();
    stopFirst();
    await settle();
    vi.advanceTimersByTime(2000);
    await settle();
    expect(live()).toHaveLength(1);
    expect(live()[0]).not.toBe(first);
    stopSecond();
  });

  it("without Web Locks gives every tab its own stream and no channel", async () => {
    const { seen } = stubOrigin({ locks: false });
    const stopFirst = followEvents(new QueryClient());
    const stopSecond = followEvents(new QueryClient());
    expect(urls()).toEqual(["/api/events", "/api/events"]);
    expect(FakeChannel.open.size).toBe(0);

    live()[0]?.send(note(7));
    await settle();
    expect(seen(FACTORY_EVENT)).toBe(1);
    stopFirst();
    stopSecond();
  });

  it("without BroadcastChannel gives every tab its own stream instead of one that nobody hears", async () => {
    stubOrigin({ channel: false });
    const stopFirst = followEvents(new QueryClient());
    const stopSecond = followEvents(new QueryClient());
    await settle();
    expect(urls()).toEqual(["/api/events", "/api/events"]);
    stopFirst();
    stopSecond();
  });

  it("leaves when the page is hidden and, restored, refetches and resumes after the last id", async () => {
    const { page } = stubOrigin();
    const client = new QueryClient();
    const invalidated = vi.spyOn(client, "invalidateQueries");
    const stop = followEvents(client);
    await settle();
    expect(urls()).toEqual(["/api/events"]);
    live()[0]?.send(note(7));
    invalidated.mockClear();

    page.dispatchEvent(pageEvent("pagehide", true));
    await settle();
    // A page in the back/forward cache holds no connection.
    expect(live()).toEqual([]);

    page.dispatchEvent(pageEvent("pageshow", true));
    await settle();
    expect(invalidated).toHaveBeenCalledWith();
    expect(urls()).toEqual(["/api/events?since=7"]);

    // A normal load's pageshow and a second restore open nothing more.
    page.dispatchEvent(pageEvent("pageshow", false));
    page.dispatchEvent(pageEvent("pageshow", true));
    await settle();
    expect(live()).toHaveLength(1);

    stop();
    page.dispatchEvent(pageEvent("pageshow", true));
    await settle();
    expect(live()).toEqual([]);
    expect(FakeEventSource.all).toHaveLength(2);
  });
});
