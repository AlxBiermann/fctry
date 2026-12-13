import type { AttentionRow } from "@fctry/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COLLAPSE_MS,
  NeedsYouNotifier,
  mayNotify,
  noticeFor,
  permissionOf,
  rowHref,
  type Notice,
  type NotifyContext,
} from "./rules.ts";

function row(taskId: string, overrides: Partial<AttentionRow> = {}): AttentionRow {
  return {
    source: "needs_human",
    taskId,
    stage: "building",
    projectId: "aletha",
    projectName: "aletha",
    area: "build",
    title: `Task ${taskId}`,
    reason: "Agent is waiting for input",
    since: "2026-12-10T10:00:00.000Z",
    action: "open",
    ...overrides,
  };
}

describe("noticeFor", () => {
  it("names one task, its reason and project, tagged with the task id", () => {
    expect(
      noticeFor([row("B-14", { reason: "Ready to merge", projectName: "storefront" })]),
    ).toEqual({
      title: "B-14 needs you",
      body: "Ready to merge\nstorefront",
      tag: "B-14",
      href: "/build/B-14",
    });
  });

  it("takes an approval notification straight to its run, including the project", () => {
    const notice = noticeFor([row("B-14", { source: "blocked", action: "answer", runId: "r/9" })]);
    expect(notice?.href).toBe("/agents?run=r%2F9&project=aletha");
  });

  it("collapses several tasks into one notification that opens Home", () => {
    const notice = noticeFor([row("B-1"), row("R-2"), row("X-3")]);
    expect(notice?.title).toBe("3 tasks need you");
    expect(notice?.href).toBe("/");
    expect(notice?.body).toBe("B-1 Task B-1\nR-2 Task R-2\nX-3 Task X-3");
  });

  it("has nothing to say for no rows", () => {
    expect(noticeFor([])).toBeNull();
  });
});

describe("rowHref", () => {
  it("opens the task under its area, plugin kinds under Build", () => {
    expect(rowHref(row("F-2", { area: "refine" }))).toBe("/refine/F-2");
    expect(rowHref(row("P-1", { area: null }))).toBe("/build/P-1");
  });

  it("opens the tab that shows the reason when the row names one", () => {
    const withTab = { ...row("R-3", { area: "review" }), tab: "review" };
    expect(rowHref(withTab)).toBe("/review/R-3?tab=review");
  });
});

describe("permissionOf", () => {
  it("is unsupported without Notification", () => {
    expect(permissionOf({})).toBe("unsupported");
    expect(permissionOf({ Notification: undefined })).toBe("unsupported");
  });

  it("reads the browser's permission", () => {
    expect(permissionOf({ Notification: { permission: "default" } })).toBe("default");
    expect(permissionOf({ Notification: { permission: "denied" } })).toBe("denied");
    expect(permissionOf({ Notification: { permission: "granted" } })).toBe("granted");
  });
});

describe("mayNotify", () => {
  const ready: NotifyContext = {
    permission: "granted",
    enabled: true,
    leader: true,
    visible: false,
    focused: false,
  };

  it("notifies the leader tab in the background with permission and the switch on", () => {
    expect(mayNotify(ready)).toBe(true);
    expect(mayNotify({ ...ready, visible: true })).toBe(true);
    expect(mayNotify({ ...ready, focused: true })).toBe(true);
  });

  it("stays quiet while the tab is visible and focused", () => {
    expect(mayNotify({ ...ready, visible: true, focused: true })).toBe(false);
  });

  it("stays quiet without permission, with the switch off, or in another tab", () => {
    for (const permission of ["default", "denied", "unsupported"] as const) {
      expect(mayNotify({ ...ready, permission })).toBe(false);
    }
    expect(mayNotify({ ...ready, enabled: false })).toBe(false);
    expect(mayNotify({ ...ready, leader: false })).toBe(false);
  });
});

describe("NeedsYouNotifier", () => {
  let shown: Notice[];
  let allowed: boolean;
  let notifier: NeedsYouNotifier;

  beforeEach(() => {
    vi.useFakeTimers();
    shown = [];
    allowed = true;
    notifier = new NeedsYouNotifier({
      canNotify: () => allowed,
      show: (notice) => shown.push(notice),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function titles(): string[] {
    return shown.map((notice) => notice.title);
  }

  it("takes the first snapshot as the baseline", () => {
    notifier.snapshot([row("B-1"), row("B-2")]);
    notifier.snapshot([row("B-1"), row("B-2")]);
    vi.advanceTimersByTime(COLLAPSE_MS);
    expect(shown).toEqual([]);
  });

  it("notifies once for a row that appears, after the collapse window", () => {
    notifier.snapshot([row("B-1")]);
    notifier.snapshot([row("B-1"), row("B-2")]);
    vi.advanceTimersByTime(COLLAPSE_MS - 1);
    expect(shown).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(titles()).toEqual(["B-2 needs you"]);
    notifier.snapshot([row("B-1"), row("B-2")]);
    vi.advanceTimersByTime(COLLAPSE_MS);
    expect(titles()).toEqual(["B-2 needs you"]);
  });

  it("collapses rows that appear within a second into one notification", () => {
    notifier.snapshot([]);
    notifier.snapshot([row("B-1")]);
    vi.advanceTimersByTime(400);
    notifier.snapshot([row("B-1"), row("R-2")]);
    vi.advanceTimersByTime(400);
    notifier.snapshot([row("B-1"), row("R-2"), row("X-3")]);
    vi.advanceTimersByTime(200);
    expect(titles()).toEqual(["3 tasks need you"]);
  });

  it("notifies a row that appears after the window on its own", () => {
    notifier.snapshot([]);
    notifier.snapshot([row("B-1")]);
    vi.advanceTimersByTime(COLLAPSE_MS);
    notifier.snapshot([row("B-1"), row("B-2")]);
    vi.advanceTimersByTime(COLLAPSE_MS);
    expect(titles()).toEqual(["B-1 needs you", "B-2 needs you"]);
  });

  it("drops a row that left before its notification was due", () => {
    notifier.snapshot([]);
    notifier.snapshot([row("B-1"), row("B-2")]);
    notifier.snapshot([row("B-2")]);
    vi.advanceTimersByTime(COLLAPSE_MS);
    expect(titles()).toEqual(["B-2 needs you"]);
  });

  it("notifies again for a task that left and came back", () => {
    notifier.snapshot([]);
    notifier.snapshot([row("B-1")]);
    vi.advanceTimersByTime(COLLAPSE_MS);
    notifier.snapshot([]);
    notifier.snapshot([row("B-1", { reason: "Ready to merge" })]);
    vi.advanceTimersByTime(COLLAPSE_MS);
    expect(shown.map((notice) => notice.body)).toEqual([
      "Agent is waiting for input\naletha",
      "Ready to merge\naletha",
    ]);
  });

  it("shows nothing for rows that appeared while it may not notify, also not later", () => {
    notifier.snapshot([]);
    allowed = false;
    notifier.snapshot([row("B-1")]);
    vi.advanceTimersByTime(COLLAPSE_MS);
    allowed = true;
    notifier.snapshot([row("B-1")]);
    vi.advanceTimersByTime(COLLAPSE_MS);
    expect(shown).toEqual([]);
  });

  it("takes the next snapshot after a reset (a reconnect replay) as a new baseline", () => {
    notifier.snapshot([row("B-1")]);
    notifier.snapshot([row("B-1"), row("B-2")]);
    notifier.reset();
    vi.advanceTimersByTime(COLLAPSE_MS);
    notifier.snapshot([row("B-1"), row("B-2"), row("B-3")]);
    vi.advanceTimersByTime(COLLAPSE_MS);
    expect(shown).toEqual([]);
    notifier.snapshot([row("B-1"), row("B-2"), row("B-3"), row("B-4")]);
    vi.advanceTimersByTime(COLLAPSE_MS);
    expect(titles()).toEqual(["B-4 needs you"]);
  });
});
