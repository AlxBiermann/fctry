import type { FactoryEvent, TaskDetail } from "@fctry/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActivityTab, type LoadOlderEvents } from "./ActivityTab.tsx";
import { DETAIL_FIXTURES, FIXTURE_NOW } from "./fixtures.ts";

afterEach(cleanup);

function note(id: number, text: string): FactoryEvent {
  return {
    id,
    ts: new Date(FIXTURE_NOW - (100 - id) * 60_000).toISOString(),
    projectId: "p",
    taskId: "B-1",
    type: "task.note",
    actor: "agent",
    data: { text },
  };
}

function taskWith(events: FactoryEvent[], eventCount: number): TaskDetail {
  const fixture = DETAIL_FIXTURES.find((entry) => entry.id === "ready");
  if (fixture === undefined) throw new Error("no fixture ready");
  return { ...fixture.task, events, handovers: [], eventCount };
}

describe("ActivityTab", () => {
  it("reads older events before the oldest shown one and stops when no more exist", async () => {
    const loadOlder = vi.fn<LoadOlderEvents>(() =>
      Promise.resolve({ events: [note(3, "Older note.")], hasMore: false }),
    );
    const task = taskWith([note(5, "Newest note."), note(4, "Second note.")], 3);
    render(<ActivityTab task={task} now={FIXTURE_NOW} loadOlder={loadOlder} />);
    expect(screen.queryByText("Older note.")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show older" }));
    expect(loadOlder.mock.calls[0]?.slice(0, 2)).toEqual([task.id, 4]);
    expect(await screen.findByText("Older note.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show older" })).toBeNull();
  });

  it("offers no older events when the task came with all of them", () => {
    render(<ActivityTab task={taskWith([note(1, "Only note.")], 1)} now={FIXTURE_NOW} />);
    expect(screen.queryByRole("button", { name: "Show older" })).toBeNull();
  });

  it("shows a failed page as an error and lets the reader ask again", async () => {
    const loadOlder = vi.fn<LoadOlderEvents>(() =>
      Promise.reject(new Error("The daemon is gone.")),
    );
    render(
      <ActivityTab
        task={taskWith([note(2, "A note.")], 2)}
        now={FIXTURE_NOW}
        loadOlder={loadOlder}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Show older" }));
    expect((await screen.findByRole("alert")).textContent).toBe("The daemon is gone.");
    expect(screen.getByRole("button", { name: "Show older" })).toBeTruthy();
  });

  it("shows session bookkeeping only when the switch is on", () => {
    const ended: FactoryEvent = {
      ...note(2, ""),
      type: "session.ended",
      data: { sessionId: "s1", reason: "replaced" },
    };
    render(<ActivityTab task={taskWith([ended, note(1, "A note.")], 2)} now={FIXTURE_NOW} />);
    expect(screen.queryByText("A session ended: replaced.")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Show session bookkeeping" }));
    expect(screen.getByText("A session ended: replaced.")).toBeTruthy();
  });
});
