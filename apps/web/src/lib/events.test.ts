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
import { describe, expect, it } from "vitest";
import { applyEvent, invalidationKeys } from "./events.ts";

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
