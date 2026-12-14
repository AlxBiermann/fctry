import {
  DEFAULT_LAUNCHERS,
  type AgentsView,
  type ReleaseStatus,
  type SettingsView,
} from "@fctry/core";

/** herdr installed and enabled, the default launchers plus one of the owner's. */
export const settingsFixture: SettingsView = {
  config: {
    port: 4780,
    herdr: { enabled: true, client: "herdr" },
    launchers: [
      ...DEFAULT_LAUNCHERS,
      {
        id: "start-codex",
        title: "Start with Codex",
        harness: "codex",
        prompt: "/fctry:start {task.id}",
      },
    ],
    projectDefaults: {
      harness: "claude",
      worktrees: true,
      autoLaunch: { reviewer: true, worker: false },
    },
    agents: {},
    scheduler: { maxConcurrentAgents: 5, maxRetries: 0, autoLaunch: false },
    reviewRounds: 2,
    updateCheck: true,
  },
  home: "/Users/you/.fctry",
  version: "0.1.0",
  skillsRoot: "/Users/you/.fctry/run/skills",
  entrySkillsDir: "/Users/you/.fctry/run/skills/core",
  herdr: { available: true, version: "herdr 0.9.3" },
  herdrApp: { available: true, version: "herdr-app 0.1.20 with hc 0.1.23" },
};

/** herdr not on PATH: the toggle is disabled with its sentence. */
export const noHerdrSettingsFixture: SettingsView = {
  ...settingsFixture,
  config: {
    port: 4791,
    herdr: { enabled: false, client: "herdr" },
    launchers: [...DEFAULT_LAUNCHERS],
    projectDefaults: {
      harness: "claude",
      worktrees: true,
      autoLaunch: { reviewer: true, worker: false },
    },
    agents: {},
    scheduler: { maxConcurrentAgents: 2, maxRetries: 1, autoLaunch: true },
    reviewRounds: 2,
    updateCheck: true,
  },
  herdr: { available: false, version: null },
  herdrApp: { available: false, version: null },
};

/** The daemon runs 0.1.0 and npm has 0.2.0. */
export const releaseFixture: ReleaseStatus = {
  current: "0.1.0",
  latest: "0.2.0",
  updateAvailable: true,
  checkedAt: "2026-12-09T08:00:00.000Z",
  checking: true,
};

const PROCESSES: AgentsView["processes"] = [
  {
    ref: "core/build",
    title: "Build",
    kind: "build",
    stages: [
      { id: "ready", title: "Ready", driver: "human", role: null, skill: null },
      { id: "building", title: "Building", driver: "agent", role: "worker", skill: "core/build" },
      {
        id: "validating",
        title: "Validating",
        driver: "system",
        role: null,
        skill: "core/validate",
      },
      {
        id: "reviewing",
        title: "Reviewing",
        driver: "agent",
        role: "reviewer",
        skill: "core/review",
      },
      { id: "pr", title: "PR", driver: "agent", role: "worker", skill: "core/ship" },
      { id: "merged", title: "Merged", driver: null, role: null, skill: null },
    ],
  },
  {
    ref: "core/refine",
    title: "Refine",
    kind: "refine",
    stages: [
      { id: "inbox", title: "Inbox", driver: "human", role: null, skill: null },
      { id: "grilling", title: "Grilling", driver: "agent", role: "worker", skill: "core/refine" },
      { id: "spec", title: "Spec", driver: "human", role: null, skill: null },
      { id: "approved", title: "Approved", driver: null, role: null, skill: null },
    ],
  },
];

/** Agents for all projects: a strong reviewer working headless, a cheap model for shipping. */
export const agentsFixture: AgentsView = {
  project: null,
  processes: PROCESSES,
  defaults: {
    "core/build": {
      harness: {
        worker: "claude --model sonnet",
        reviewer: "claude --model opus --effort high",
      },
      runtime: { reviewer: { kind: "acp", command: 'claude-agent-acp --label "review desk"' } },
      stages: { pr: { claude: { model: "haiku", effort: "low" }, codex: { effort: "low" } } },
    },
  },
  overrides: null,
};

/** One project's agents: its own reviewer, a worker in Pi and a codex model for shipping. */
export const agentsProjectFixture: AgentsView = {
  ...agentsFixture,
  project: { id: "aletha", name: "aletha", harness: "claude" },
  overrides: {
    "core/build": {
      harness: { reviewer: "codex -m gpt-5.5" },
      runtime: { worker: { kind: "pi" } },
      stages: { pr: { codex: { model: "gpt-5.5-mini" } } },
    },
  },
};
