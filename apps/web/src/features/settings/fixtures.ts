import { DEFAULT_LAUNCHERS, type SettingsView } from "@fctry/core";

/** herdr installed and enabled, the default launchers plus one of the owner's. */
export const settingsFixture: SettingsView = {
  config: {
    port: 4780,
    herdr: { enabled: true },
    launchers: [
      ...DEFAULT_LAUNCHERS,
      {
        id: "start-codex",
        title: "Start with Codex",
        harness: "codex",
        prompt: "/fctry:start {task.id}",
      },
    ],
  },
  home: "/Users/you/.fctry",
  version: "0.1.0",
  skillsRoot: "/Users/you/.fctry/run/skills",
  entrySkillsDir: "/Users/you/.fctry/run/skills/core",
  herdr: { available: true, version: "herdr 0.9.3" },
};

/** herdr not on PATH: the toggle is disabled with its sentence. */
export const noHerdrSettingsFixture: SettingsView = {
  ...settingsFixture,
  config: { port: 4791, herdr: { enabled: false }, launchers: [...DEFAULT_LAUNCHERS] },
  herdr: { available: false, version: null },
};
