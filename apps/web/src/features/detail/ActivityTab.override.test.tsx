import type { EventDataMap, EventType, FactoryEvent, Handover, TaskDetail } from "@fctry/core";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ActivityTab } from "./ActivityTab.tsx";
import { DETAIL_FIXTURES, FIXTURE_NOW } from "./fixtures.ts";

afterEach(cleanup);

let nextId = 0;

function ev<T extends EventType>(type: T, data: EventDataMap[T]): FactoryEvent {
  nextId += 1;
  return {
    id: nextId,
    ts: new Date(FIXTURE_NOW - (100 - nextId) * 60_000).toISOString(),
    projectId: "p",
    taskId: "B-1",
    type,
    actor: "ui",
    data,
  } as FactoryEvent;
}

function handover(id: string, summary: string): Handover {
  return {
    id,
    taskId: "B-1",
    sessionId: null,
    by: "ui",
    createdAt: new Date(FIXTURE_NOW - 60_000).toISOString(),
    body: { summary, done: [], next: [], openQuestions: [], files: [] },
    git: null,
    consumedAt: null,
  };
}

/** A build task with these events (oldest first) and handovers. */
function taskWith(history: FactoryEvent[], handovers: Handover[] = []): TaskDetail {
  const fixture = DETAIL_FIXTURES.find((entry) => entry.id === "ready");
  if (fixture === undefined) throw new Error("no fixture ready");
  const events = [...history].reverse();
  return { ...fixture.task, stage: "building", events, handovers, eventCount: events.length };
}

const group = (name: string) => screen.getByRole("region", { name });

describe("ActivityTab overrides", () => {
  it("shows a paused override once with its mode, reason and handover", () => {
    const history = [
      ev("task.stage_changed", { from: "ready", to: "reviewing", forced: false }),
      ev("task.stage_changed", { from: "reviewing", to: "building", forced: true, override: true }),
      ev("task.overridden", {
        fromStage: "reviewing",
        fromStatus: "active",
        stage: "building",
        status: "paused",
        note: "The review agent loops.",
        mode: "move",
        handoverId: "h1",
      }),
      ev("task.paused", { handoverId: "h1", summary: "Fix the retry first.", override: true }),
    ];
    render(
      <ActivityTab
        task={taskWith(history, [handover("h1", "Fix the retry first.")])}
        now={FIXTURE_NOW}
      />,
    );

    const building = group("Building");
    expect(within(building).getAllByRole("listitem")).toHaveLength(1);
    expect(
      within(building).getByText(
        "Moved from Reviewing (active) to Building (paused) by override, move only. Reason: The review agent loops.",
      ),
    ).toBeTruthy();
    expect(within(building).getByRole("article", { name: "Handover by ui" })).toBeTruthy();
    expect(screen.getAllByText(/The review agent loops\./)).toHaveLength(1);
    expect(screen.queryByText("Paused and left a handover.")).toBeNull();
    expect(screen.queryByText(/Moved from Reviewing to Building/)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Handovers" })).toBeNull();

    fireEvent.click(screen.getByRole("checkbox", { name: "Show session bookkeeping" }));
    expect(within(building).getByText("Paused by override.")).toBeTruthy();
    expect(
      within(building).getByText("Moved from Reviewing to Building by override."),
    ).toBeTruthy();
    expect(screen.getAllByRole("article", { name: "Handover by ui" })).toHaveLength(1);
  });

  it("names a held move, a continued move and a stage continued where it is", () => {
    const history = [
      ev("task.overridden", {
        fromStage: "reviewing",
        fromStatus: "needs_human",
        stage: "building",
        status: "active",
        note: null,
        mode: "move",
        handoverId: null,
      }),
      ev("task.overridden", {
        fromStage: "building",
        fromStatus: "active",
        stage: "building",
        status: "active",
        note: null,
        mode: "continue",
        handoverId: null,
      }),
      ev("task.overridden", {
        fromStage: "building",
        fromStatus: "active",
        stage: "validating",
        status: "active",
        note: null,
        mode: "continue",
        handoverId: null,
      }),
    ];
    render(<ActivityTab task={taskWith(history)} now={FIXTURE_NOW} />);
    expect(
      screen.getByText(
        "Moved from Reviewing (needs a human) to Building (active) by override, move only. Automation is held.",
      ),
    ).toBeTruthy();
    expect(
      within(group("Building")).getByText("Continued Building (active) by override."),
    ).toBeTruthy();
    expect(
      within(group("Validating")).getByText(
        "Moved from Building (active) to Validating (active) by override, then continued.",
      ),
    ).toBeTruthy();
  });

  it("shows an override to a human once, with the reason only in the override entry", () => {
    const history = [
      ev("task.stage_changed", { from: "ready", to: "building", forced: false }),
      ev("task.overridden", {
        fromStage: "building",
        fromStatus: "active",
        stage: "building",
        status: "needs_human",
        note: "Pick the schema.",
        mode: "move",
        handoverId: null,
      }),
      ev("task.needs_human", { reason: "Pick the schema.", override: true }),
    ];
    render(<ActivityTab task={taskWith(history)} now={FIXTURE_NOW} />);
    expect(
      screen.getByText(
        "Changed Building from active to needs a human by override, move only. Reason: Pick the schema.",
      ),
    ).toBeTruthy();
    expect(screen.getAllByText(/Pick the schema\./)).toHaveLength(1);
  });

  it("keeps an override recorded before modes readable, with its pause and handover", () => {
    const history = [
      ev("task.stage_changed", { from: "ready", to: "building", forced: true }),
      ev("task.overridden", {
        fromStage: "ready",
        fromStatus: "active",
        stage: "building",
        status: "paused",
        note: "Old reason.",
      }),
      ev("task.paused", { handoverId: "h0", summary: "Old reason." }),
    ];
    render(
      <ActivityTab task={taskWith(history, [handover("h0", "Old reason.")])} now={FIXTURE_NOW} />,
    );
    const building = group("Building");
    expect(
      within(building).getByText(
        "Process overridden: Ready (active) → Building (paused). Reason: Old reason.",
      ),
    ).toBeTruthy();
    expect(within(building).getByText("Paused and left a handover.")).toBeTruthy();
    expect(
      within(building).getByText("Moved from Ready to Building past its guards."),
    ).toBeTruthy();
    expect(within(building).getAllByRole("article", { name: "Handover by ui" })).toHaveLength(1);
  });
});
