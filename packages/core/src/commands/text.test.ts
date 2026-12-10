import { describe, expect, it } from "vitest";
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
});
