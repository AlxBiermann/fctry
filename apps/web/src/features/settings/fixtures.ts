import { DEFAULT_LAUNCHERS, type SettingsView } from "@fctry/core";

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
    projectDefaults: { worktrees: true, autoLaunch: { reviewer: true, worker: false } },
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
    projectDefaults: { worktrees: true, autoLaunch: { reviewer: true, worker: false } },
  },
  herdr: { available: false, version: null },
  herdrApp: { available: false, version: null },
};
