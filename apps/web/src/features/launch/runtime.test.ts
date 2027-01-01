import { processSchema, type Agents } from "@fctry/core";
import { describe, expect, it } from "vitest";
import buildJson from "../../../../../plugins/core/processes/build.json" with { type: "json" };
import refineJson from "../../../../../plugins/core/processes/refine.json" with { type: "json" };
import reviewJson from "../../../../../plugins/core/processes/review.json" with { type: "json" };
import { activeRuntimes } from "../plugin-ui/context.tsx";
import {
  anyRuntime,
  continuesWithoutAgent,
  defaultLauncher,
  launchRuntime,
  staleLaunch,
  taskRuntime,
  type RuntimeConfig,
} from "./runtime.ts";

const buildProcess = processSchema.parse(buildJson);
const refineProcess = processSchema.parse(refineJson);
const reviewProcess = processSchema.parse(reviewJson);
/**
 * The review process whose first stage hands the task straight to `posting`, a worker stage: the
 * reviewer stage that follows `inbox` in the stage order is not where `Start` leads.
 */
const skipsReviewer = {
  ...reviewProcess,
  transitions: reviewProcess.transitions.map((transition) =>
    transition.from === "inbox" ? { ...transition, to: "posting" } : transition,
  ),
};

function config(herdr: boolean, agents: Agents = {}): RuntimeConfig {
  return { herdr: { enabled: herdr }, agents };
}

describe("taskRuntime", () => {
  const reviewerPi: Agents = { "core/review": { runtime: { reviewer: { kind: "pi" } } } };
  const workerPi: Agents = { "core/review": { runtime: { worker: { kind: "pi" } } } };
  const at = (stage: string, process = reviewProcess) => ({
    stage,
    process,
    process_id: "core/review",
    project: { settings: { agents: {} } },
  });

  it("takes the runtime of the role of the agent stage the first stage's transition leads to", () => {
    expect(taskRuntime(config(false, reviewerPi), at("inbox"))).toBe("pi");
    expect(taskRuntime(config(false, reviewerPi), at("inbox", skipsReviewer))).toBeNull();
    expect(taskRuntime(config(false, workerPi), at("inbox", skipsReviewer))).toBe("pi");
  });

  it("has none for a stage no agent works, even with herdr on", () => {
    expect(taskRuntime(config(true), at("triage"))).toBeNull();
    expect(taskRuntime(config(true), at("gone"))).toBeNull();
    expect(taskRuntime(config(true), at("reviewing"))).toBe("herdr");
  });
});

describe("launchRuntime", () => {
  const pi: Agents = { "core/build": { runtime: { worker: { kind: "pi" } } } };

  it("only lets the plugin's project select its approved runtime and never substitutes herdr", () => {
    const plugin = {
      id: "desk",
      version: "1.0.0",
      projectId: "alpha",
      approved: true,
      manifest: {
        schema: 1 as const,
        id: "desk",
        name: "Workbench",
        version: "1.0.0",
        server: "server.mjs" as const,
        agentRuntime: {},
      },
    };
    const role: Agents = { "core/build": { runtime: { worker: { kind: "plugin/desk" } } } };
    const runtimes = activeRuntimes([plugin], "alpha");
    const other = activeRuntimes([plugin], "beta");
    expect(activeRuntimes([{ ...plugin, approved: false }], "alpha")).toEqual([]);
    expect(other).toEqual([]);
    expect(launchRuntime({ ...config(true), runtimes }, role, "core/build", "worker")).toBe(
      "plugin/desk",
    );
    expect(
      launchRuntime({ ...config(true), runtimes: other }, role, "core/build", "worker"),
    ).toBeNull();
    expect(anyRuntime({ ...config(true), runtimes: other }, [{ settings: { agents: role } }])).toBe(
      false,
    );
    expect(anyRuntime({ ...config(false), runtimes }, [{ settings: { agents: role } }])).toBe(true);
  });

  it("without a runtime starts in herdr while it is enabled and gives the copy field otherwise", () => {
    expect(launchRuntime(config(true), undefined, "core/build", "worker")).toBe("herdr");
    expect(launchRuntime(config(false), undefined, "core/build", "worker")).toBeNull();
  });

  it("starts a headless role even with herdr off, and only that role", () => {
    expect(launchRuntime(config(false, pi), undefined, "core/build", "worker")).toBe("pi");
    expect(launchRuntime(config(false, pi), undefined, "core/build", "reviewer")).toBeNull();
    expect(launchRuntime(config(false, pi), undefined, "core/fix", "worker")).toBeNull();
  });

  it("lets the project's runtime win over the one for all projects", () => {
    const acp: Agents = { "core/build": { runtime: { worker: { kind: "acp" } } } };
    expect(launchRuntime(config(false, pi), acp, "core/build", "worker")).toBe("acp");
    expect(launchRuntime(config(false), acp, "core/build", "worker")).toBe("acp");
    expect(launchRuntime(config(true, pi), {}, "core/build", "worker")).toBe("pi");
  });

  it("gives the copy field for herdr chosen while herdr is off", () => {
    const herdr: Agents = { "core/build": { runtime: { reviewer: { kind: "herdr" } } } };
    expect(launchRuntime(config(false), herdr, "core/build", "reviewer")).toBeNull();
  });
});

describe("continuesWithoutAgent", () => {
  const at = (stage: string, status: "active" | "paused", process = buildProcess) => ({
    stage,
    status,
    process,
  });

  it("holds for a task paused in its gate", () => {
    expect(continuesWithoutAgent(at("validating", "paused"))).toBe(true);
    expect(continuesWithoutAgent(at("validating", "active"))).toBe(false);
    expect(continuesWithoutAgent(at("building", "paused"))).toBe(false);
    expect(continuesWithoutAgent(at("reviewing", "paused"))).toBe(false);
  });

  it("holds for a task paused in a human stage after the first: spec approval and triage", () => {
    expect(continuesWithoutAgent(at("spec", "paused", refineProcess))).toBe(true);
    expect(continuesWithoutAgent(at("triage", "paused", reviewProcess))).toBe(true);
    expect(continuesWithoutAgent(at("triage", "active", reviewProcess))).toBe(false);
  });

  it("does not hold for a first human stage that hands the task to an agent", () => {
    expect(continuesWithoutAgent(at("ready", "paused"))).toBe(false);
    expect(continuesWithoutAgent(at("inbox", "paused", reviewProcess))).toBe(false);
  });
});

describe("staleLaunch", () => {
  const task = (stage: string, status: "active" | "paused") => ({
    id: "B-14",
    stage,
    status,
    process: buildProcess,
  });

  it("lets a launch run on the task as the human saw it", () => {
    expect(staleLaunch(task("building", "paused"), { paused: true, stage: "building" })).toBeNull();
    expect(staleLaunch(task("ready", "active"), { paused: false, stage: "ready" })).toBeNull();
  });

  it("refuses a continue once the task is no longer paused, never turning it into a start", () => {
    expect(staleLaunch(task("building", "active"), { paused: true, stage: "building" })).toBe(
      "Task B-14 is no longer paused, so it was not continued. Check its current stage.",
    );
    expect(staleLaunch(task("reviewing", "paused"), { paused: true, stage: "building" })).toBe(
      "Task B-14 is in Reviewing now, so it was not continued. Check its current stage.",
    );
  });

  it("refuses a start once the task was paused or moved on", () => {
    expect(staleLaunch(task("ready", "paused"), { paused: false, stage: "ready" })).toBe(
      "Task B-14 was paused meanwhile, so no agent started. Continue the task instead.",
    );
    expect(staleLaunch(task("building", "active"), { paused: false, stage: "ready" })).toBe(
      "Task B-14 is in Building now, so no agent started. Check its current stage.",
    );
  });
});

describe("defaultLauncher", () => {
  const task = (
    stage: string,
    status: "active" | "paused",
    started: boolean,
    process = buildProcess,
  ) => ({ stage, status, process, started_at: started ? "2026-12-13T09:40:00.000Z" : null });

  it("picks the launcher agent.start picks for the stage", () => {
    expect(defaultLauncher(task("building", "paused", true))).toBe("continue");
    expect(defaultLauncher(task("reviewing", "active", true))).toBe("review");
    expect(defaultLauncher(task("ready", "active", true))).toBe("start");
    expect(defaultLauncher(task("building", "active", false))).toBe("start");
    expect(defaultLauncher(task("building", "active", true))).toBe("continue");
    expect(defaultLauncher(task("inbox", "active", false, reviewProcess))).toBe("review");
    expect(defaultLauncher(task("inbox", "active", false, skipsReviewer))).toBe("start");
  });
});

describe("anyRuntime", () => {
  it("is true with herdr on or a headless role in any scope, not for herdr chosen while off", () => {
    const acp: Agents = { "core/review": { runtime: { reviewer: { kind: "acp" } } } };
    const herdr: Agents = { "core/review": { runtime: { reviewer: { kind: "herdr" } } } };
    expect(anyRuntime(config(true), [])).toBe(true);
    expect(anyRuntime(config(false), [])).toBe(false);
    expect(anyRuntime(config(false, herdr), [])).toBe(false);
    expect(anyRuntime(config(false), [{ settings: { agents: {} } }])).toBe(false);
    expect(anyRuntime(config(false), [{ settings: { agents: acp } }])).toBe(true);
  });
});
