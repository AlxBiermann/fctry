import { describe, expect, it } from "vitest";
import { harnessArgv } from "../command-line.ts";
import {
  MAX_AGENT_GUIDANCE,
  applyAgentsPatch,
  processAgentsSchema,
  resolveAgents,
  runtimeChoiceSchema,
  runtimeCommand,
  runtimeFor,
} from "./agents.ts";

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
  it("uses a project's preferences in full, then inherits again without changing the T3 model", () => {
    const ref = "core/build";
    const runtime = {
      worker: { kind: "t3", modelSelection: { instanceId: "local", model: "agent-1" } },
    } as const;
    const defaults = applyAgentsPatch({}, { [ref]: { guidance: "  Offer alternatives.  " } });
    expect(defaults).toEqual({ [ref]: { guidance: "Offer alternatives." } });
    const own = applyAgentsPatch({}, { [ref]: { runtime, guidance: "Ask in German." } });
    expect(resolveAgents(defaults, own, ref)).toMatchObject({
      runtime,
      guidance: "Ask in German.",
    });
    const reset = applyAgentsPatch(own, { [ref]: { runtime } });
    expect(resolveAgents(defaults, reset, ref)).toMatchObject({
      runtime,
      guidance: "Offer alternatives.",
    });
    expect(resolveAgents(defaults, reset, "core/fix")).not.toHaveProperty("guidance");
    expect(applyAgentsPatch(defaults, { [ref]: null })).toEqual({});
  });

  it("accepts bounded multiline guidance and rejects blank or invalid text", () => {
    const accepted = (guidance: string) => processAgentsSchema.safeParse({ guidance }).success;
    expect(accepted("Ask first.\nUse German.")).toBe(true);
    expect(accepted("x".repeat(MAX_AGENT_GUIDANCE))).toBe(true);
    expect(accepted("x".repeat(MAX_AGENT_GUIDANCE + 1))).toBe(false);
    expect(accepted(" ")).toBe(false);
    expect(accepted("Hello\0")).toBe(false);
  });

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
      runtime: {},
      stages: { pr: { claude: { model: "haiku" }, codex: { model: "o3" } } },
    });
    expect(resolveAgents({}, {}, "core/build")).toEqual({ harness: {}, runtime: {}, stages: {} });
  });
});

describe("runtime choices", () => {
  it("takes a headless runtime with a command quoted as in a shell", () => {
    const choice = runtimeChoiceSchema.parse({
      kind: "acp",
      command: `claude-agent-acp --label "night shift" 'a\\b'`,
    });
    const command = runtimeCommand(choice);
    expect(command === null ? null : harnessArgv(command)).toEqual([
      "claude-agent-acp",
      "--label",
      "night shift",
      "a\\b",
    ]);
  });

  it("refuses an open quote, a blank command, an unknown runtime and a command for herdr", () => {
    const accepted = (value: unknown) => runtimeChoiceSchema.safeParse(value).success;
    expect(accepted({ kind: "pi", command: 'pi --mode "rpc' })).toBe(false);
    expect(accepted({ kind: "pi", command: "  " })).toBe(false);
    expect(accepted({ kind: "copy" })).toBe(false);
    expect(accepted({ kind: "acp", command: "x", extra: true })).toBe(false);
    expect(accepted({ kind: "herdr", command: "claude" })).toBe(false);
    expect(accepted({ kind: "herdr" })).toBe(true);
    expect(processAgentsSchema.safeParse({ runtime: { boss: { kind: "acp" } } }).success).toBe(
      false,
    );
  });

  it("starts the default command of a runtime without one; herdr starts the harness", () => {
    expect(runtimeCommand({ kind: "acp" })).toBe("claude-agent-acp");
    expect(harnessArgv(runtimeCommand({ kind: "pi" }) ?? "")).toEqual(["pi", "--mode", "rpc"]);
    expect(runtimeCommand({ kind: "herdr" })).toBeNull();
  });

  it("keeps the runtime of an entry on a patch and drops an empty runtime map", () => {
    const current = { "core/build": { harness: { worker: "claude" } } };
    expect(
      applyAgentsPatch(current, {
        "core/build": {
          harness: { worker: "claude" },
          runtime: { reviewer: { kind: "pi", command: "pi --mode rpc --model x" } },
        },
        "core/refine": { runtime: {} },
      }),
    ).toEqual({
      "core/build": {
        harness: { worker: "claude" },
        runtime: { reviewer: { kind: "pi", command: "pi --mode rpc --model x" } },
      },
    });
  });

  it("takes a role's runtime whole from the project, else from all projects", () => {
    const resolved = resolveAgents(
      {
        "core/build": {
          runtime: {
            worker: { kind: "acp", command: "claude-agent-acp --x" },
            reviewer: { kind: "herdr" },
          },
        },
      },
      { "core/build": { runtime: { worker: { kind: "pi" } } } },
      "core/build",
    );
    expect(resolved.runtime).toEqual({ worker: { kind: "pi" }, reviewer: { kind: "herdr" } });
    expect(runtimeCommand(resolved.runtime.worker ?? { kind: "herdr" })).toBe("pi --mode rpc");
  });

  it("runs an unset role in herdr while it is enabled, else copies the prompt", () => {
    const unset = resolveAgents({}, {}, "core/build");
    expect(runtimeFor(unset, "worker", true)).toEqual({ kind: "herdr" });
    expect(runtimeFor(unset, "worker", false)).toBeNull();
    const chosen = resolveAgents(
      { "core/build": { runtime: { worker: { kind: "herdr" }, reviewer: { kind: "acp" } } } },
      {},
      "core/build",
    );
    expect(runtimeFor(chosen, "worker", false)).toBeNull();
    expect(runtimeFor(chosen, "reviewer", false)).toEqual({ kind: "acp" });
  });
});
