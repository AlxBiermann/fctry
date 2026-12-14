import type { GateConfigView, ProjectSummary } from "@fctry/core";

export const projectsFixture: ProjectSummary[] = [
  {
    id: "aletha",
    name: "aletha",
    repoPath: "/Users/you/Develop/aletha",
    defaultBranch: "main",
    harness: "claude",
    settings: { worktrees: true, autoLaunch: { reviewer: true, worker: false }, agents: {} },
    createdAt: "2026-11-02T09:00:00.000Z",
    taskCounts: { active: 5, paused: 1, needs_human: 2, done: 31, cancelled: 2 },
  },
  {
    id: "fctry",
    name: "fctry",
    repoPath: "/Users/you/Develop/fctry",
    defaultBranch: "main",
    harness: "codex",
    settings: { worktrees: true, autoLaunch: { reviewer: false, worker: false }, agents: {} },
    createdAt: "2026-12-01T12:00:00.000Z",
    taskCounts: { active: 2, paused: 0, needs_human: 1, done: 4, cancelled: 0 },
  },
  {
    id: "notes",
    name: "Field notes",
    repoPath: "/Users/you/Develop/notes",
    defaultBranch: "trunk",
    harness: "claude",
    settings: { worktrees: false, autoLaunch: { reviewer: true, worker: true }, agents: {} },
    createdAt: "2026-12-08T17:00:00.000Z",
    taskCounts: { active: 0, paused: 0, needs_human: 0, done: 0, cancelled: 0 },
  },
];

/** `gate.config` per project: a valid file, no file, an invalid file. */
export const gateConfigsFixture: Record<string, GateConfigView> = {
  aletha: {
    scope: "repo",
    path: "/Users/you/Develop/aletha/.fctry/gate.json",
    exists: true,
    config: {
      schema: 1,
      budgetSeconds: 600,
      checks: [
        { id: "typecheck", run: "pnpm typecheck" },
        { id: "lint", run: "pnpm lint", fix: "pnpm lint --fix", files: ["src/**", "*.config.ts"] },
        { id: "test", run: "pnpm test" },
      ],
    },
    problems: [],
  },
  fctry: {
    scope: "repo",
    path: "/Users/you/Develop/fctry/.fctry/gate.json",
    exists: false,
    config: null,
    problems: [],
  },
  notes: {
    scope: "repo",
    path: "/Users/you/Develop/notes/.fctry/gate.json",
    exists: true,
    config: null,
    problems: [
      "checks.0.id: expected a kebab-case id (a-z, 0-9, -)",
      "budgetSeconds: must be a positive integer",
    ],
  },
};
