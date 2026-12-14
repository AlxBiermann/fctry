import type { EventDataMap, EventType, FactoryEvent } from "@fctry/core";
import { describe, expect, it } from "vitest";
import {
  addPage,
  gateLine,
  groupActivity,
  groupHeading,
  hasOlder,
  mergeEvents,
  NO_OLDER,
  olderCursor,
  type ActivityEntry,
  type GateEntry,
} from "./activity.ts";

let nextId = 0;

/** An event with the next id; build a history oldest first, then reverse it as `task.get` does. */
function ev<T extends EventType>(type: T, data: EventDataMap[T]): FactoryEvent {
  nextId += 1;
  return {
    id: nextId,
    ts: new Date(Date.UTC(2026, 11, 9, 12, 0, nextId)).toISOString(),
    projectId: "p",
    taskId: "B-1",
    type,
    actor: "agent",
    data,
  } as FactoryEvent;
}

const newestFirst = (events: FactoryEvent[]) => [...events].reverse();

const move = (from: string, to: string) => ev("task.stage_changed", { from, to, forced: false });
const check = (runId: string, id: string, status: "pass" | "fail") =>
  ev("gate.check_finished", {
    runId,
    check: { id, status, lines: [], fix: null, reason: null, durationMs: 10 },
  });

function describeEntry(entry: ActivityEntry): string {
  return entry.kind === "gate" ? gateLine(entry) : entry.event.type;
}

const title = (id: string) => `${id.charAt(0).toUpperCase()}${id.slice(1)}`;

describe("groupActivity", () => {
  it("groups events by stage pass, newest first, and names the review round in the heading", () => {
    const history = [
      ev("task.created", {
        kind: "build",
        process: "core/build",
        stage: "ready",
        title: "t",
        parentTaskId: null,
      }),
      move("ready", "building"),
      ev("task.note", { text: "on it" }),
      move("building", "reviewing"),
      ev("review.submitted", {
        reviewId: "r1",
        round: 2,
        verdict: "changes-requested",
        sessionId: "s1",
      }),
    ];
    const groups = groupActivity(newestFirst(history), "reviewing", false);
    expect(groups.map((group) => groupHeading(group, title))).toEqual([
      "Reviewing, round 2",
      "Building",
      "Ready",
    ]);
    expect(groups[0]?.entries.map(describeEntry)).toEqual([
      "review.submitted",
      "task.stage_changed",
    ]);
    expect(groups[2]?.entries.map(describeEntry)).toEqual(["task.created"]);
  });

  it("starts a page without its stage change in the stage the oldest loaded change left", () => {
    const history = [ev("task.note", { text: "x" }), move("validating", "reviewing")];
    const groups = groupActivity(newestFirst(history), "reviewing", false);
    expect(groups.map((group) => group.stage)).toEqual(["reviewing", "validating"]);
  });

  it("collapses a gate run into one entry at the place of its newest event", () => {
    const history = [
      move("building", "validating"),
      ev("gate.started", { runId: "g1", trigger: "stage", checks: ["lint", "test", "a", "b"] }),
      check("g1", "lint", "pass"),
      ev("task.note", { text: "between checks" }),
      check("g1", "test", "pass"),
      check("g1", "a", "pass"),
      check("g1", "b", "pass"),
      ev("gate.finished", { runId: "g1", green: true, failed: [] }),
    ];
    const [group] = groupActivity(newestFirst(history), "validating", false);
    expect(group?.entries.map(describeEntry)).toEqual([
      "Gate green, 4 checks",
      "task.note",
      "task.stage_changed",
    ]);
    const run = group?.entries[0] as GateEntry;
    expect(run.checks.map((event) => event.data.check.id)).toEqual(["lint", "test", "a", "b"]);
  });

  it("names a red run and a running one, also when the start of the run is not loaded", () => {
    const red = [
      ev("gate.started", { runId: "g2", trigger: "stage", checks: ["lint", "test"] }),
      check("g2", "lint", "fail"),
      check("g2", "test", "pass"),
      ev("gate.finished", { runId: "g2", green: false, failed: ["lint"] }),
    ];
    const [redGroup] = groupActivity(newestFirst(red), "validating", false);
    const redRun = redGroup?.entries[0] as GateEntry;
    expect(gateLine(redRun)).toBe("Gate red, 2 checks");
    expect(redRun.failed).toEqual(["lint"]);

    const running = [check("g3", "lint", "pass")];
    const [runningGroup] = groupActivity(newestFirst(running), "validating", false);
    expect(gateLine(runningGroup?.entries[0] as GateEntry)).toBe("Gate running, 1 of 1 check");
  });

  it("hides session bookkeeping unless asked, and counts what it hid", () => {
    const history = [
      ev("session.started", { sessionId: "s1", role: "worker", agentLabel: "claude" }),
      ev("session.ended", { sessionId: "s1", reason: "replaced" }),
      ev("agent.state_changed", { name: "claude", from: "working", to: "idle" }),
      ev("task.status_changed", { from: "active", to: "paused" }),
    ];
    const [quiet] = groupActivity(newestFirst(history), "building", false);
    expect(quiet?.entries.map(describeEntry)).toEqual(["session.started"]);
    expect(quiet?.hidden).toBe(3);

    const [all] = groupActivity(newestFirst(history), "building", true);
    expect(all?.entries).toHaveLength(4);
    expect(all?.hidden).toBe(0);
  });

  it("marks stage changes, a human needed and review verdicts as important, notes not", () => {
    const history = [
      move("building", "validating"),
      ev("task.needs_human", { reason: "stuck" }),
      ev("task.note", { text: "x" }),
    ];
    const [group] = groupActivity(newestFirst(history), "validating", false);
    expect(
      group?.entries.map((entry) => (entry.kind === "event" ? entry.important : null)),
    ).toEqual([false, true, true]);
  });
});

describe("groupActivity with overrides", () => {
  const overridden = (
    data: Partial<EventDataMap["task.overridden"]> & { fromStage: string; stage: string },
  ) =>
    ev("task.overridden", {
      fromStatus: "active",
      status: "active",
      note: null,
      mode: "move",
      handoverId: null,
      ...data,
    });
  const forced = (from: string, to: string) =>
    ev("task.stage_changed", { from, to, forced: true, override: true });

  it("shows an override as one entry in the stage it entered, in either order of its events", () => {
    const stageFirst = [
      move("building", "reviewing"),
      ev("task.note", { text: "before" }),
      forced("reviewing", "building"),
      ev("task.status_changed", { from: "active", to: "paused" }),
      overridden({ fromStage: "reviewing", stage: "building", status: "paused" }),
      ev("task.paused", { handoverId: "h1", summary: "Paused in Building.", override: true }),
      ev("task.note", { text: "after" }),
    ];
    const overrideFirst = [
      move("building", "reviewing"),
      ev("task.note", { text: "before" }),
      overridden({ fromStage: "reviewing", stage: "building", status: "paused" }),
      forced("reviewing", "building"),
      ev("task.paused", { handoverId: "h1", summary: "Paused in Building.", override: true }),
      ev("task.note", { text: "after" }),
    ];
    for (const history of [stageFirst, overrideFirst]) {
      const groups = groupActivity(newestFirst(history), "building", false);
      expect(groups.map((group) => group.stage)).toEqual(["building", "reviewing"]);
      expect(groups[0]?.entries.map(describeEntry)).toEqual(["task.note", "task.overridden"]);
      expect(groups[1]?.entries.map(describeEntry)).toEqual(["task.note", "task.stage_changed"]);
    }
  });

  it("shows the effects an override names only with bookkeeping, in order", () => {
    const history = [
      move("ready", "building"),
      forced("building", "reviewing"),
      overridden({ fromStage: "building", fromStatus: "paused", stage: "reviewing" }),
      ev("task.continued", { sessionId: null, handoverId: null, override: true }),
    ];
    const [quiet] = groupActivity(newestFirst(history), "reviewing", false);
    expect(quiet?.entries.map(describeEntry)).toEqual(["task.overridden"]);
    expect(quiet?.hidden).toBe(2);

    const [all] = groupActivity(newestFirst(history), "reviewing", true);
    expect(all?.entries.map(describeEntry)).toEqual([
      "task.continued",
      "task.overridden",
      "task.stage_changed",
    ]);
    expect(all?.entries.map((entry) => (entry.kind === "event" ? entry.important : null))).toEqual([
      false,
      true,
      true,
    ]);
  });

  it("keeps an override within a stage in that stage's pass and hides what it caused", () => {
    const history = [
      move("ready", "building"),
      ev("task.note", { text: "x" }),
      overridden({
        fromStage: "building",
        stage: "building",
        status: "needs_human",
        note: "Check the schema first.",
      }),
      ev("task.needs_human", { reason: "Check the schema first.", override: true }),
    ];
    const groups = groupActivity(newestFirst(history), "building", false);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.entries.map(describeEntry)).toEqual([
      "task.overridden",
      "task.note",
      "task.stage_changed",
    ]);
  });

  it("still shows every event of an override recorded before overrides were flagged", () => {
    const history = [
      move("ready", "building"),
      ev("task.stage_changed", { from: "building", to: "reviewing", forced: true }),
      ev("task.overridden", {
        fromStage: "building",
        fromStatus: "active",
        stage: "reviewing",
        status: "paused",
        note: "Old reason.",
      }),
      ev("task.paused", { handoverId: "h0", summary: "Old reason." }),
    ];
    const groups = groupActivity(newestFirst(history), "reviewing", false);
    expect(groups.map((group) => group.stage)).toEqual(["reviewing", "building"]);
    expect(groups[0]?.entries.map(describeEntry)).toEqual([
      "task.paused",
      "task.overridden",
      "task.stage_changed",
    ]);
  });

  it("starts a page without the override's stage change in the stage the override left", () => {
    const history = [
      ev("task.note", { text: "x" }),
      overridden({ fromStage: "validating", stage: "ready" }),
    ];
    const groups = groupActivity(newestFirst(history), "ready", false);
    expect(groups.map((group) => group.stage)).toEqual(["ready", "validating"]);
  });

  it("opens no pass for a cancelled task overridden into the stage it is in", () => {
    const history = [
      ev("task.cancelled", { note: null }),
      overridden({ fromStage: "building", fromStatus: "cancelled", stage: "building" }),
      ev("task.continued", { sessionId: null, handoverId: null, override: true }),
    ];
    const groups = groupActivity(newestFirst(history), "building", false);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.entries.map(describeEntry)).toEqual(["task.overridden", "task.cancelled"]);
  });
});

describe("paging", () => {
  const older = newestFirst([ev("task.note", { text: "older" })]);
  const latest = newestFirst([ev("task.note", { text: "a" }), ev("task.note", { text: "b" })]);

  it("has older events while the task counts more than it came with, until a page says no", () => {
    expect(hasOlder(NO_OLDER, latest.length, 2)).toBe(false);
    expect(hasOlder(NO_OLDER, latest.length, 40)).toBe(true);
    const page = { events: [], hasMore: false };
    expect(hasOlder(addPage(NO_OLDER, page), latest.length, 40)).toBe(false);
  });

  it("asks for the page before the oldest shown event and merges pages without duplicates", () => {
    const shown = mergeEvents(latest, []);
    expect(olderCursor(shown)).toBe(latest.at(-1)?.id);

    // The first page overlaps the newest events; each event stays once, newest first.
    const pages = addPage(NO_OLDER, {
      events: [...older, ...latest.slice(1)],
      hasMore: true,
    });
    const merged = mergeEvents(latest, pages.events);
    expect(merged.map((event) => event.id)).toEqual(
      [...latest, ...older].map((event) => event.id).sort((a, b) => b - a),
    );
    expect(olderCursor(merged)).toBe(older[0]?.id);
    expect(hasOlder(pages, latest.length, 3)).toBe(true);
    expect(olderCursor([])).toBeUndefined();
  });
});
