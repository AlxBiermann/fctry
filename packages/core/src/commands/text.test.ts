import { describe, expect, it } from "vitest";
import type { Card } from "../schemas/views.ts";
import type { CommandName, CommandOutput } from "./index.ts";
import { definitions } from "./index.ts";

function text<N extends CommandName>(name: N, output: CommandOutput<N>): string | undefined {
  const format = definitions[name] as { text?: (value: CommandOutput<N>) => string };
  return format.text?.(output);
}

const run = {
  id: "g1",
  taskId: "B-1",
  trigger: "stage" as const,
  startedAt: "2026-12-09T10:00:00.000Z",
  changeKey: null,
  head: null,
  configSha: null,
};

describe("CLI text formatters", () => {
  it("print the id of a created task and of an added project", () => {
    expect(text("task.create", { id: "B-1", existed: false })).toBe("B-1");
    expect(
      text("project.add", {
        id: "aletha",
        name: "aletha",
        repoPath: "/r",
        defaultBranch: "main",
        harness: "claude",
        settings: { worktrees: true, autoLaunch: { reviewer: true, worker: false }, agents: {} },
        createdAt: "2026-12-09T10:00:00.000Z",
      }),
    ).toBe("aletha");
  });

  it("print ok or one line per problem for plugin.validate", () => {
    expect(text("plugin.validate", { ok: true, problems: [] })).toBe("ok");
    expect(
      text("plugin.validate", {
        ok: false,
        problems: [
          { path: "fctry-plugin.json", message: "id: must equal the directory name" },
          { path: "skills/a/SKILL.md", message: "missing description" },
        ],
      }),
    ).toBe(
      "fctry-plugin.json: id: must equal the directory name\nskills/a/SKILL.md: missing description",
    );
  });

  it("print the report of the gate run, or what is going on without one", () => {
    const report = "✔ lint\n✖ ok-file\nfix: touch ok.txt\ngate: RED (ok-file)";
    const finished = {
      ...run,
      finishedAt: "2026-12-09T10:01:00.000Z",
      green: false,
      checks: [],
      report,
    };
    expect(text("gate.get", { run: finished, history: [] })).toBe(report);
    const check = { lines: [], fix: null, reason: null, durationMs: null };
    const running = {
      ...run,
      finishedAt: null,
      green: null,
      report: null,
      checks: [
        { ...check, id: "lint", status: "pass" as const },
        { ...check, id: "ok-file", status: "run" as const },
      ],
    };
    expect(text("gate.get", { run: running, history: [] })).toBe("Gate running: ok-file");
    expect(text("gate.get", { run: null, history: [] })).toBe(
      "No gate has run. The gate starts when the task moves to Validating.",
    );
  });

  it("print needs you, in flight per area and the last days for dashboard.get", () => {
    const cell = { inFlight: 0, waiting: 0 };
    const out = text("dashboard.get", {
      projectId: null,
      needsYou: [
        {
          source: "needs_human",
          taskId: "B-8",
          stage: "building",
          projectId: "aletha",
          projectName: "Aletha",
          area: "build",
          title: "Retry budget per host",
          reason: "Gate report did not change between rounds: lint",
          since: "2026-12-09T10:00:00.000Z",
          action: "open",
        },
      ],
      areaCounts: { review: 0, refine: 0, build: 1, maintain: 0 },
      inFlight: [
        {
          projectId: "aletha",
          projectName: "Aletha",
          cells: { review: cell, refine: cell, build: { inFlight: 2, waiting: 1 }, maintain: cell },
        },
      ],
      lastDays: {
        days: 7,
        merged: 3,
        medianLeadTimeHours: 4.25,
        firstPassReviewRate: null,
        escalated: 1,
      },
      openErrors: 2,
    });
    expect(out).toBe(
      [
        "Needs you (1)",
        "id   project  title                  reason",
        "B-8  aletha   Retry budget per host  Gate report did not change between rounds: lint",
        "",
        "In flight (waiting)",
        "project  review  refine  build  maintain",
        "aletha   0 (0)   0 (0)   2 (1)  0 (0)",
        "",
        "Last 7 days: 3 merged, median lead time 4.3 h, first-pass review not measured, 1 escalated",
        "2 open errors: fctry error list",
      ].join("\n"),
    );
  });

  it("print the summary and each column with its cards for board.get", () => {
    const card = (id: string, title: string) =>
      ({ id, projectId: "aletha", status: "active", title }) as Card;
    const stage = (id: string, title: string) => ({
      id,
      title,
      card: "default",
      driver: null,
      terminal: false,
    });
    const out = text("board.get", {
      area: "build",
      projectId: null,
      processes: [{ ref: "core/build", title: "Build" }],
      process: "core/build",
      summary: { needsYou: 0, inFlight: 2, finishedLast7Days: 5 },
      needsYou: [],
      columns: [
        { stage: stage("inbox", "Inbox"), cards: [] },
        {
          stage: stage("building", "Building"),
          cards: [card("B-3", "Add retries\nwith a second line"), card("B-12", "Docs")],
        },
      ],
      actions: [],
    });
    expect(out).toBe(
      [
        "Build board, process core/build",
        "0 need you  2 in flight  5 finished in 7 days",
        "",
        "Inbox (0)",
        "No tasks.",
        "",
        "Building (2)",
        "id    project  status  title",
        "B-3   aletha   active  Add retries",
        "B-12  aletha   active  Docs",
      ].join("\n"),
    );
  });
});
