import { describe, expect, it } from "vitest";
import { configSchema } from "./config.ts";
import { pluginManifestSchema } from "./plugin.ts";
import { processSchema } from "./process.ts";

// The examples of docs/spec.md, sections Processes and Plugins, verbatim.
const BUILD_PROCESS = {
  schema: 1,
  id: "build",
  kind: "build",
  title: "Build",
  idPrefix: "B",
  worktree: "branch",
  limits: { maxFixRounds: 2, maxRedRounds: 3 },
  detailTabs: ["ticket", "spec", "changes", "gates", "proofs", "review", "activity"],
  stages: [
    { id: "ready", title: "Ready", card: "ready", skill: null, driver: "human" },
    { id: "building", title: "Building", card: "working", skill: "core/build", driver: "agent" },
    {
      id: "validating",
      title: "Validating",
      card: "gates",
      skill: "core/validate",
      driver: "system",
    },
    {
      id: "reviewing",
      title: "Reviewing",
      card: "findings",
      skill: "core/review",
      driver: "agent",
      role: "reviewer",
    },
    { id: "pr", title: "PR", card: "pr", skill: "core/ship", driver: "agent" },
    { id: "merged", title: "Merged", card: "done", skill: null, terminal: true },
  ],
  transitions: [
    { from: "ready", to: "building", guards: ["spec.frozen"] },
    { from: "building", to: "validating", guards: ["worktree.present"] },
    { from: "validating", to: "reviewing", guards: ["gate.green", "proofs.complete"] },
    { from: "validating", to: "building", guards: [] },
    { from: "reviewing", to: "pr", guards: ["review.approved"] },
    { from: "reviewing", to: "building", guards: [] },
    { from: "pr", to: "building", guards: ["feedback.open"] },
    { from: "pr", to: "merged", guards: ["pr.merged"] },
  ],
};

const MANIFEST = {
  schema: 1,
  id: "dependabot",
  name: "Dependabot maintenance",
  version: "0.1.0",
  description: "Triage and merge dependency updates",
  minFctryVersion: "0.1.0",
  processes: ["processes/security.json"],
  patches: [
    {
      process: "core/build",
      stageSkills: { building: "dependabot/build" },
      limits: { maxFixRounds: 1 },
      insertStages: [
        {
          after: "validating",
          stage: { id: "audit", title: "Audit", card: "gates", skill: null, driver: "system" },
          guards: ["dependabot:audit-clean"],
        },
      ],
    },
  ],
  gateChecks: [
    { id: "audit", run: "pnpm audit --audit-level high", fix: "Update the vulnerable dependency" },
  ],
  actions: [
    {
      id: "approve-merge",
      title: "Approve and merge",
      appliesTo: { process: "core/maintain", stages: ["inbox", "ready"] },
      run: "gh pr review {pr.number} --approve && gh pr merge {pr.number} --squash --delete-branch",
      via: "herdr",
      confirm: true,
      onSuccess: { prState: "merged" },
    },
  ],
  launchers: [
    {
      id: "start-claude",
      title: "Start with Claude",
      harness: "claude",
      prompt: "/fctry:start {task.id}",
    },
  ],
  hooks: [{ on: "task.needs_human", run: "node hooks/notify.mjs" }],
  server: "server.mjs",
  ui: "ui.mjs",
  cards: { advisory: "fctry-dependabot-advisory-card" },
  views: [{ id: "advisories", title: "Advisories", element: "fctry-dependabot-advisories" }],
  tabs: [
    {
      id: "advisory",
      title: "Advisory",
      element: "fctry-dependabot-advisory-tab",
      processes: ["dependabot/security"],
    },
  ],
};

describe("processSchema", () => {
  it("accepts the spec's build process", () => {
    expect(processSchema.safeParse(BUILD_PROCESS).error?.issues).toBeUndefined();
  });

  it("names a transition to an unknown stage by its path", () => {
    const result = processSchema.safeParse({
      ...BUILD_PROCESS,
      transitions: [{ from: "ready", to: "shipped", guards: [] }],
    });
    expect(result.error?.issues.map((issue) => [issue.path.join("."), issue.message])).toEqual([
      ["transitions.0.to", "shipped is not a stage of this process"],
    ]);
  });

  it("needs a driver on every stage that is not terminal", () => {
    const stages = BUILD_PROCESS.stages.map((stage) =>
      stage.id === "pr" ? { id: "pr", title: "PR", card: "pr", skill: null } : stage,
    );
    expect(processSchema.safeParse({ ...BUILD_PROCESS, stages }).success).toBe(false);
  });
});

describe("pluginManifestSchema", () => {
  it("accepts the spec's manifest example", () => {
    expect(pluginManifestSchema.safeParse(MANIFEST).error?.issues).toBeUndefined();
  });

  it("refuses an element tag outside the plugin's prefix", () => {
    const result = pluginManifestSchema.safeParse({
      ...MANIFEST,
      cards: { advisory: "fctry-other-card" },
    });
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual(["cards.advisory"]);
  });

  it("accepts a settings page element inside the plugin's prefix only", () => {
    expect(
      pluginManifestSchema.safeParse({
        ...MANIFEST,
        settingsPage: { element: "fctry-dependabot-settings" },
      }).error?.issues,
    ).toBeUndefined();
    const result = pluginManifestSchema.safeParse({
      ...MANIFEST,
      settingsPage: { element: "fctry-other-settings" },
    });
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual([
      "settingsPage.element",
    ]);
  });

  it("refuses entrySkill for a plugin named like an entry skill of fctry", () => {
    const result = pluginManifestSchema.safeParse({ ...MANIFEST, id: "plugins", entrySkill: true });
    expect(
      result.error?.issues.map((issue) => [issue.path.join("."), issue.message]),
    ).toContainEqual(["entrySkill", "plugins is an entry skill of fctry itself"]);
    expect(
      pluginManifestSchema.safeParse({
        schema: 1,
        id: "handbook",
        name: "H",
        version: "1",
        entrySkill: true,
      }).success,
    ).toBe(true);
  });

  it("refuses an unknown key", () => {
    expect(pluginManifestSchema.safeParse({ ...MANIFEST, extra: true }).success).toBe(false);
  });
});

describe("configSchema", () => {
  it("gives a config without projectDefaults the default harness and project settings", () => {
    expect(configSchema.parse({ port: 4780 }).projectDefaults).toEqual({
      harness: "claude",
      worktrees: true,
      autoLaunch: { reviewer: true, worker: false },
    });
  });
});
