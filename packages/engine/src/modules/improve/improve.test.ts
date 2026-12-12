import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FctryError, statsSchema } from "@fctry/core";
import type {
  Brief,
  Correction,
  CorrectionReport,
  ErrorRecord,
  FactoryEvent,
  NewEvent,
  Task,
} from "@fctry/core";
import { escalate, guardContext, load } from "../../flow.ts";
import { tasksModule } from "../tasks/index.ts";
import { SPEC, fixture } from "../tasks/test-helpers.ts";
import type { Fixture } from "../tasks/test-helpers.ts";
import { improveModule } from "./index.ts";

let f: Fixture;

beforeEach(async () => {
  f = await fixture([tasksModule, improveModule]);
  await f.call("project.add", { path: f.repo });
});

afterEach(async () => {
  vi.useRealTimers();
  await f.cleanup();
});

async function rejects(promise: Promise<unknown>, code: string, message?: string) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(FctryError);
  expect((error as FctryError).code).toBe(code);
  if (message !== undefined) expect((error as FctryError).message).toBe(message);
}

async function buildTask(title = "Retry on timeout"): Promise<string> {
  const created = await f.call<{ id: string }>("task.create", {
    project: "demo",
    kind: "build",
    title,
    spec: SPEC,
  });
  return created.id;
}

function task(id: string): Task {
  const row = f.engine.store.tasks.get(id);
  if (row === null) throw new Error(`no task ${id}`);
  return row;
}

/** Escalates a task the way the flow does and returns its `escalation` correction. */
async function escalated(reason: string): Promise<Correction> {
  const id = await buildTask();
  f.moveTo(id, "building");
  f.engine.store.transaction(() => escalate(f.engine, task(id), reason, "system"));
  await f.call("task.get", { id });
  const rows = await f.call<Correction[]>("correction.list", {});
  const row = rows.find((r) => r.source === `task:${id}/escalation`);
  if (row === undefined) throw new Error(`no escalation correction for ${id}`);
  return row;
}

function improveTasks(): Task[] {
  return f.engine.store.tasks.list({ processId: "core/improve" });
}

describe("automatic corrections", () => {
  it("records each blocker and major finding of a review, not minor ones", async () => {
    const id = await buildTask();
    await f.call("task.start", { id }, "agent");
    f.moveTo(id, "reviewing");
    const reviewer = await f.call<Brief>("task.start", { id, role: "reviewer" }, "agent");
    await f.call(
      "review.submit",
      {
        id,
        sessionId: reviewer.sessionId,
        verdict: "changes-requested",
        findings: [
          { severity: "blocker", file: "src/a.ts", line: 3, summary: "Retries forever" },
          { severity: "minor", file: "src/a.ts", line: 9, summary: "Long name" },
          { severity: "major", file: "src/b.ts", line: null, summary: "No timeout test" },
        ],
      },
      "agent",
    );
    const rows = await f.call<Correction[]>("correction.list", { project: "demo" });
    expect(
      rows.map((r) => ({ class: r.class, source: r.source, note: r.note, taskId: r.taskId })),
    ).toEqual(
      expect.arrayContaining([
        {
          class: "unclassified",
          source: `task:${id}/review:1/R1-F1`,
          note: "Retries forever",
          taskId: id,
        },
        {
          class: "unclassified",
          source: `task:${id}/review:1/R1-F3`,
          note: "No timeout test",
          taskId: id,
        },
      ]),
    );
    expect(rows.filter((r) => r.source.includes("/review:"))).toHaveLength(2);
    const added = f.engine.store.events.listByTask(id).filter((e) => e.type === "correction.added");
    expect(added).toHaveLength(2);
  });

  it("records an escalation and a resolve note, not a resolve without one", async () => {
    const first = await escalated("Gate is still red after 3 rounds: lint");
    expect(first).toMatchObject({
      class: "unclassified",
      note: "Gate is still red after 3 rounds: lint",
      projectId: "demo",
      rule: null,
    });
    const id = first.taskId ?? "";
    await f.call("task.resolve", { id, action: "retry", note: "Run the linter first" });
    const second = await escalated("stuck");
    await f.call("task.resolve", { id: second.taskId ?? "", action: "cancel" });
    const human = (await f.call<Correction[]>("correction.list", {})).filter((r) =>
      r.source.endsWith("/human"),
    );
    expect(human.map((r) => [r.source, r.note])).toEqual([
      [`task:${id}/human`, "Run the linter first"],
    ]);
  });
});

describe("classes and improve tasks", () => {
  it("proposes exactly one improve task when a class reaches two distinct tasks", async () => {
    const a = await escalated("Forgot the migration");
    const b = await escalated("Migration missing again");
    // Two corrections on the same task do not make a class due.
    const sameTask = await f.call<Correction>("correction.add", {
      task: a.taskId ?? "",
      class: "missing-migration",
      source: "manual",
      note: "Spotted in review",
    });
    expect(sameTask.projectId).toBe("demo");
    await f.call("correction.classify", { id: a.id, class: "missing-migration" });
    expect(improveTasks()).toHaveLength(0);

    await f.call("correction.classify", { id: b.id, class: "missing-migration" });
    const created = improveTasks();
    expect(created).toHaveLength(1);
    const improve = created[0];
    expect(improve).toMatchObject({
      project_id: "demo",
      kind: "maintain",
      process_id: "core/improve",
      stage: "proposed",
      status: "active",
      title: "Enforce: missing-migration",
      input: { class: "missing-migration" },
    });
    expect(improve?.id).toMatch(/^I-\d+$/);
    expect(improve?.ticket?.body).toContain(
      `- task:${a.taskId ?? ""}/escalation: Forgot the migration`,
    );
    expect(improve?.ticket?.body).toContain(
      `- task:${b.taskId ?? ""}/escalation: Migration missing again`,
    );

    const c = await escalated("Third time");
    await f.call("correction.classify", { id: c.id, class: "missing-migration" });
    expect(improveTasks()).toHaveLength(1);

    const report = await f.call<CorrectionReport>("correction.report", {});
    expect(report.due).toEqual([
      {
        class: "missing-migration",
        occurrences: 4,
        tasks: 3,
        rule: null,
        improveTaskId: improve?.id ?? null,
      },
    ]);
  });

  it("puts the improve task in the project with the most occurrences", async () => {
    const other = `${f.root}/other`;
    execFileSync("git", ["init", "-q", "-b", "main", other]);
    execFileSync("git", ["-C", other, "commit", "-q", "--allow-empty", "-m", "init"], {
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "T",
        GIT_AUTHOR_EMAIL: "t@example.com",
        GIT_COMMITTER_NAME: "T",
        GIT_COMMITTER_EMAIL: "t@example.com",
      },
    });
    await f.call("project.add", { path: other });
    const otherTask = await f.call<{ id: string }>("task.create", {
      project: "other",
      kind: "build",
      title: "Other",
    });
    const demoTask = await buildTask();
    for (const note of ["one", "two"]) {
      await f.call("correction.add", {
        task: otherTask.id,
        class: "flaky-wait",
        source: "manual",
        note,
      });
    }
    expect(improveTasks()).toHaveLength(0);
    await f.call("correction.add", {
      task: demoTask,
      class: "flaky-wait",
      source: "manual",
      note: "three",
    });
    expect(improveTasks().map((t) => t.project_id)).toEqual(["other"]);
  });

  it("makes correction.ruled pass once the class has a rule", async () => {
    const a = await escalated("No retry test");
    const b = await escalated("No retry test either");
    await f.call("correction.classify", { id: a.id, class: "untested-retry" });
    await f.call("correction.classify", { id: b.id, class: "untested-retry" });
    const improve = improveTasks()[0];
    if (improve === undefined) throw new Error("no improve task");
    const loaded = load(f.engine, improve.id);
    const transition = loaded.process.transitions.find((t) => t.to === "enforced");
    if (transition === undefined) throw new Error("no enforced transition");
    const ruled = async () =>
      f.engine.guards.evaluate(
        ["correction.ruled"],
        await guardContext(f.engine, load(f.engine, improve.id), transition, "agent"),
      );
    expect(await ruled()).toEqual({
      ok: false,
      reasons: ["The correction class has no rule yet."],
    });

    const result = await f.call("correction.rule", {
      class: "untested-retry",
      rule: "lint rule no-untested-retry",
    });
    expect(result).toEqual({
      class: "untested-retry",
      rule: "lint rule no-untested-retry",
      corrections: 2,
    });
    expect(await ruled()).toEqual({ ok: true, reasons: [] });

    // A later correction of the class carries the rule, and the class is no longer due.
    const c = await escalated("Again");
    const classified = await f.call<Correction>("correction.classify", {
      id: c.id,
      class: "untested-retry",
    });
    expect(classified.rule).toBe("lint rule no-untested-retry");
    const report = await f.call<CorrectionReport>("correction.report", {});
    expect(report.due).toEqual([]);
    expect(report.classes).toEqual([
      {
        class: "untested-retry",
        occurrences: 3,
        tasks: 3,
        rule: "lint rule no-untested-retry",
        improveTaskId: improve.id,
      },
    ]);
  });

  it("refuses a rule for a reserved or unknown class", async () => {
    await rejects(
      f.call("correction.rule", { class: "dismissed", rule: "x" }),
      "invalid_input",
      "class: dismissed is reserved and takes no rule",
    );
    await rejects(f.call("correction.rule", { class: "unclassified", rule: "x" }), "invalid_input");
    await rejects(
      f.call("correction.rule", { class: "never-seen", rule: "x" }),
      "not_found",
      "No correction has class never-seen",
    );
    await rejects(f.call("correction.classify", { id: "nope", class: "x" }), "not_found");
    await rejects(
      f.call("correction.classify", { id: "nope", class: "Not Kebab" }),
      "invalid_input",
    );
  });

  it("drops dismissed corrections from the report and never proposes for them", async () => {
    const a = await escalated("Flaky network");
    const b = await escalated("Flaky network again");
    await f.call("correction.classify", { id: a.id, class: "dismissed" });
    await f.call("correction.classify", { id: b.id, class: "dismissed" });
    expect(improveTasks()).toHaveLength(0);
    const report = await f.call<CorrectionReport>("correction.report", {});
    expect(report).toEqual({ due: [], classes: [] });
    expect(await f.call<Correction[]>("correction.list", { class: "dismissed" })).toHaveLength(2);
  });
});

describe("errors", () => {
  it("reports, lists open ones by default and resolves", async () => {
    const id = await buildTask();
    const row = await f.call<ErrorRecord>(
      "error.report",
      { task: id, message: "npm install failed", detail: "EACCES" },
      "agent",
    );
    expect(row).toMatchObject({
      projectId: "demo",
      taskId: id,
      source: "agent",
      message: "npm install failed",
      detail: "EACCES",
      resolvedAt: null,
    });
    const event = f.engine.store.events
      .listByTask(id)
      .find((e): e is FactoryEvent<"error.reported"> => e.type === "error.reported");
    expect(event?.data).toEqual({
      errorId: row.id,
      source: "agent",
      message: "npm install failed",
    });

    expect((await f.call<ErrorRecord[]>("error.list", {})).map((e) => e.id)).toEqual([row.id]);
    const resolved = await f.call<ErrorRecord>("error.resolve", { id: row.id });
    expect(resolved.resolvedAt).not.toBeNull();
    expect(await f.call<ErrorRecord[]>("error.list", {})).toEqual([]);
    expect(
      (await f.call<ErrorRecord[]>("error.list", { resolved: true })).map((e) => e.id),
    ).toEqual([row.id]);
    await rejects(
      f.call("error.report", { task: "B-99", message: "x" }, "agent"),
      "not_found",
      "Task B-99 not found",
    );
    await rejects(f.call("error.resolve", { id: "nope" }), "not_found", "Error nope not found");
  });
});

describe("stats.get", () => {
  const DAY = "2026-03-02";
  const at = (time: string) => `${DAY}T${time}:00.000Z`;

  function stageChange(id: string, from: string, to: string, time: string): void {
    vi.setSystemTime(new Date(at(time)));
    f.engine.store.transaction(() => {
      f.engine.emit({
        projectId: "demo",
        taskId: id,
        type: "task.stage_changed",
        actor: "system",
        data: { from, to, forced: false },
      });
      f.engine.store.tasks.update(id, { stage: to });
    });
  }

  it("matches hand-computed figures over a fixture event log", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // Five build tasks: created 08:00, ready until 09:00, building for k hours (k = 1..5),
    // finished 2k hours after starting at 09:00.
    for (let k = 1; k <= 5; k += 1) {
      vi.setSystemTime(new Date(at("08:00")));
      const id = await buildTask(`Task ${String(k)}`);
      stageChange(id, "ready", "building", "09:00");
      stageChange(id, "building", "validating", `${String(9 + k).padStart(2, "0")}:00`);
      f.engine.store.tasks.update(id, {
        status: "done",
        started_at: at("09:00"),
        finished_at: at(`${String(9 + 2 * k).padStart(2, "0")}:00`),
      });
      if (k === 1) {
        f.engine.store.transaction(() =>
          f.engine.emit({
            projectId: "demo",
            taskId: id,
            type: "task.needs_human",
            actor: "system",
            data: { reason: "stuck" },
          }),
        );
      }
    }
    // One refine task finished after one hour: a process with a denominator of 1.
    vi.setSystemTime(new Date(at("08:00")));
    const refine = await f.call<{ id: string }>("task.create", {
      project: "demo",
      kind: "refine",
      title: "Refine",
    });
    f.engine.store.tasks.update(refine.id, {
      status: "done",
      started_at: at("10:00"),
      finished_at: at("11:00"),
    });

    vi.setSystemTime(new Date("2026-03-03T12:00:00.000Z"));
    const stats = statsSchema.parse(await f.call("stats.get", { project: "demo", days: 7 }));

    expect(stats.finishedPerDay).toHaveLength(7);
    expect(stats.finishedPerDay.find((d) => d.date === DAY)?.count).toBe(6);
    expect(stats.finishedPerDay.reduce((sum, d) => sum + d.count, 0)).toBe(6);
    expect(stats.leadTime).toEqual(
      expect.arrayContaining([
        { process: "core/build", processTitle: "Build", n: 5, p50Hours: 6, p90Hours: 10 },
        { process: "core/refine", processTitle: "Refine", n: 1, p50Hours: null, p90Hours: null },
      ]),
    );
    expect(stats.stageTime).toEqual(
      expect.arrayContaining([
        {
          process: "core/build",
          processTitle: "Build",
          stage: "ready",
          stageTitle: "Ready",
          n: 5,
          medianHours: 1,
        },
        {
          process: "core/build",
          processTitle: "Build",
          stage: "building",
          stageTitle: "Building",
          n: 5,
          medianHours: 3,
        },
      ]),
    );
    expect(stats.stageTime).toHaveLength(2);
    expect(stats.escalationRate).toBeCloseTo(1 / 6);
    expect(stats.meanFixRounds).toBe(0);
    expect(stats.pausesPerFinishedTask).toBe(0);
    expect(stats.firstPassReviewRate).toBeNull();
    expect(stats.medianPausedHours).toBeNull();
    expect(stats.proofCoverage).toBeNull();
    expect(stats.redRate).toEqual([]);
  });

  it("reads only the period, keeping stages and pauses that cross its start", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const emitAt = (ts: string, event: NewEvent) => {
      vi.setSystemTime(new Date(ts));
      f.engine.store.transaction(() => f.engine.emit(event));
    };
    const current: string[] = [];
    for (let k = 1; k <= 5; k += 1) {
      // History before the period: a finished task whose events all predate it.
      vi.setSystemTime(new Date("2026-02-01T08:00:00.000Z"));
      const old = await buildTask(`Old ${String(k)}`);
      f.moveTo(old, "building");
      f.engine.store.tasks.update(old, {
        status: "done",
        started_at: "2026-02-01T08:00:00.000Z",
        finished_at: "2026-02-01T09:00:00.000Z",
      });
      // Entered `ready` at 20:00 the day before, left it at 02:00: 6 hours across midnight.
      vi.setSystemTime(new Date("2026-03-01T20:00:00.000Z"));
      const id = await buildTask(`Task ${String(k)}`);
      current.push(id);
      const base = { projectId: "demo", taskId: id, actor: "system" } as const;
      emitAt("2026-03-01T22:00:00.000Z", {
        ...base,
        type: "task.paused",
        data: { handoverId: "h", summary: "s" },
      });
      emitAt("2026-03-02T01:00:00.000Z", {
        ...base,
        type: "task.continued",
        data: { sessionId: "s", handoverId: "h" },
      });
      stageChange(id, "ready", "building", "02:00");
    }

    const now = "2026-03-02T12:00:00.000Z";
    vi.setSystemTime(new Date(now));
    const input = f.engine.store.stats({ projectId: "demo", days: 1, now });
    expect(input.tasks.map((t) => t.id).sort()).toEqual([...current].sort());
    expect(input.events.every((e) => e.taskId !== null && current.includes(e.taskId))).toBe(true);

    const stats = statsSchema.parse(await f.call("stats.get", { project: "demo", days: 1 }));
    expect(stats.finishedPerDay).toEqual([{ date: DAY, count: 0 }]);
    expect(stats.leadTime).toEqual([]);
    expect(stats.stageTime).toEqual([
      expect.objectContaining({ stage: "ready", n: 5, medianHours: 6 }),
    ]);
    expect(stats.medianPausedHours).toBe(3);
  });

  it("refuses more days than a year and an unknown project", async () => {
    await rejects(f.call("stats.get", { project: "demo", days: 367 }), "invalid_input");
    await rejects(f.call("stats.get", { project: "nope" }), "not_found", "Project nope not found");
  });
});
