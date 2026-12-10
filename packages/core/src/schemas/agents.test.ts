import { describe, expect, it } from "vitest";
import { applyAgentsPatch, resolveAgents } from "./agents.ts";

describe("applyAgentsPatch", () => {
  it("replaces the processes it names, drops empty maps and removes empty or null entries", () => {
    const current = {
      "core/build": { harness: { worker: "claude" } },
      "core/refine": { harness: { worker: "codex" } },
    };
    expect(
      applyAgentsPatch(current, {
        "core/build": { harness: {}, stages: { pr: { claude: { model: "haiku" } }, building: {} } },
        "core/refine": null,
        "core/review": { harness: {}, stages: {} },
      }),
    ).toEqual({ "core/build": { stages: { pr: { claude: { model: "haiku" } } } } });
  });
});

describe("resolveAgents", () => {
  it("takes the project's role harness and per-program stage hints over those for all projects", () => {
    const resolved = resolveAgents(
      {
        "core/build": {
          harness: { worker: "claude", reviewer: "claude --model opus" },
          stages: { pr: { claude: { model: "haiku" }, codex: { effort: "low" } } },
        },
      },
      {
        "core/build": { harness: { worker: "codex" }, stages: { pr: { codex: { model: "o3" } } } },
      },
      "core/build",
    );
    expect(resolved).toEqual({
      harness: { worker: "codex", reviewer: "claude --model opus" },
      stages: { pr: { claude: { model: "haiku" }, codex: { model: "o3" } } },
    });
    expect(resolveAgents({}, {}, "core/build")).toEqual({ harness: {}, stages: {} });
  });
});
