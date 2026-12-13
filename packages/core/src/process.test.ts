import { describe, expect, it } from "vitest";
import {
  agentStage,
  backTransition,
  firstAgentStageAtOrBefore,
  forwardTransition,
  isInFlightStage,
  resolveProcess,
  stageOf,
  terminalStage,
  transitionsFrom,
  unknownProcessProblem,
} from "./process.ts";
import { processSchema } from "./schemas/process.ts";
import type { ProcessPatch } from "./schemas/process.ts";

// The core/build process of docs/spec.md, section Processes.
const BUILD = processSchema.parse({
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
});

const AUDIT_STAGE = {
  id: "audit",
  title: "Audit",
  card: "gates",
  skill: null,
  driver: "system" as const,
};

function patch(overrides: Partial<ProcessPatch>): ProcessPatch {
  return { process: "core/build", ...overrides };
}

describe("process helpers", () => {
  it("finds forward and back transitions in file order", () => {
    expect(transitionsFrom(BUILD, "pr").map((t) => t.to)).toEqual(["building", "merged"]);
    expect(forwardTransition(BUILD, "pr")?.to).toBe("merged");
    expect(backTransition(BUILD, "pr")?.to).toBe("building");
    expect(forwardTransition(BUILD, "validating")?.guards).toEqual([
      "gate.green",
      "proofs.complete",
    ]);
    expect(backTransition(BUILD, "ready")).toBeNull();
    expect(forwardTransition(BUILD, "merged")).toBeNull();
  });

  it("launches the actual forward target, never a skipped stage or a gate", () => {
    const process = {
      ...BUILD,
      transitions: [{ from: "ready", to: "reviewing", guards: [] }, ...BUILD.transitions],
    };
    expect(agentStage(process, { stage: "ready" })?.role).toBe("reviewer");
    expect(agentStage(process, { stage: "validating" })).toBeNull();
    expect(agentStage({ ...process, transitions: [] }, { stage: "ready" })).toBeNull();
  });

  it("finds the earliest agent stage at or before a stage", () => {
    expect(firstAgentStageAtOrBefore(BUILD, "reviewing")?.id).toBe("building");
    expect(firstAgentStageAtOrBefore(BUILD, "validating")?.id).toBe("building");
    expect(firstAgentStageAtOrBefore(BUILD, "ready")).toBeNull();
    expect(firstAgentStageAtOrBefore(BUILD, "nope")).toBeNull();
  });

  it("names the terminal stage and the in-flight stages", () => {
    expect(terminalStage(BUILD)?.id).toBe("merged");
    const inFlight = BUILD.stages.filter(isInFlightStage).map((stage) => stage.id);
    expect(inFlight).toEqual(["building", "validating", "reviewing", "pr"]);
    expect(stageOf(BUILD, "nope")).toBeNull();
  });
});

describe("resolveProcess", () => {
  const pluginGuards = (id: string) => id === "dependabot:audit-clean";

  it("returns the base unchanged without patches for it", () => {
    const other = {
      pluginId: "x",
      patch: patch({ process: "core/refine", limits: { maxFixRounds: 0 } }),
    };
    expect(resolveProcess("core/build", BUILD, [other])).toEqual({ process: BUILD, errors: [] });
  });

  it("applies stage skills and partial limits", () => {
    const { process, errors } = resolveProcess("core/build", BUILD, [
      {
        pluginId: "dependabot",
        patch: patch({
          stageSkills: { building: "dependabot/build" },
          limits: { maxFixRounds: 1 },
        }),
      },
    ]);
    expect(errors).toEqual([]);
    expect(stageOf(process, "building")?.skill).toBe("dependabot/build");
    expect(process.limits).toEqual({ maxFixRounds: 1, maxRedRounds: 3 });
    expect(stageOf(BUILD, "building")?.skill).toBe("core/build");
  });

  it("splits the forward transition leaving `after` for an inserted stage", () => {
    const { process, errors } = resolveProcess(
      "core/build",
      BUILD,
      [
        {
          pluginId: "dependabot",
          patch: patch({
            insertStages: [
              { after: "validating", stage: AUDIT_STAGE, guards: ["dependabot:audit-clean"] },
            ],
          }),
        },
      ],
      pluginGuards,
    );
    expect(errors).toEqual([]);
    expect(process.stages.map((stage) => stage.id)).toEqual([
      "ready",
      "building",
      "validating",
      "audit",
      "reviewing",
      "pr",
      "merged",
    ]);
    expect(transitionsFrom(process, "validating")).toEqual([
      { from: "validating", to: "audit", guards: ["gate.green", "proofs.complete"] },
      { from: "validating", to: "building", guards: [] },
    ]);
    expect(transitionsFrom(process, "audit")).toEqual([
      { from: "audit", to: "reviewing", guards: ["dependabot:audit-clean"] },
    ]);
    expect(processSchema.safeParse(process).success).toBe(true);
  });

  it("applies patches in order, a later one seeing an earlier inserted stage", () => {
    const { process, errors } = resolveProcess("core/build", BUILD, [
      {
        pluginId: "a",
        patch: patch({ insertStages: [{ after: "validating", stage: AUDIT_STAGE, guards: [] }] }),
      },
      {
        pluginId: "b",
        patch: patch({
          stageSkills: { audit: "b/audit" },
          insertStages: [
            {
              after: "audit",
              stage: { ...AUDIT_STAGE, id: "license", title: "License" },
              guards: ["gate.green"],
            },
          ],
        }),
      },
    ]);
    expect(errors).toEqual([]);
    expect(process.stages.map((stage) => stage.id).slice(2, 6)).toEqual([
      "validating",
      "audit",
      "license",
      "reviewing",
    ]);
    expect(stageOf(process, "audit")?.skill).toBe("b/audit");
    expect(forwardTransition(process, "license")).toEqual({
      from: "license",
      to: "reviewing",
      guards: ["gate.green"],
    });
  });

  it("refuses a patch naming an unknown stage or guard and keeps the other patches", () => {
    const good = { pluginId: "good", patch: patch({ limits: { maxRedRounds: 5 } }) };
    const { process, errors } = resolveProcess("core/build", BUILD, [
      { pluginId: "skills", patch: patch({ stageSkills: { nope: "skills/x" } }) },
      {
        pluginId: "after",
        patch: patch({ insertStages: [{ after: "nope", stage: AUDIT_STAGE, guards: [] }] }),
      },
      {
        pluginId: "guard",
        patch: patch({
          insertStages: [{ after: "validating", stage: AUDIT_STAGE, guards: ["x:unknown"] }],
        }),
      },
      {
        pluginId: "dup",
        patch: patch({
          insertStages: [{ after: "validating", stage: { ...AUDIT_STAGE, id: "pr" }, guards: [] }],
        }),
      },
      {
        pluginId: "terminal",
        patch: patch({ insertStages: [{ after: "merged", stage: AUDIT_STAGE, guards: [] }] }),
      },
      good,
    ]);
    expect(errors).toEqual([
      { pluginId: "skills", problems: ["Process core/build has no stage nope"] },
      { pluginId: "after", problems: ["Process core/build has no stage nope"] },
      { pluginId: "guard", problems: ["Unknown guard x:unknown"] },
      { pluginId: "dup", problems: ["Process core/build already has a stage pr"] },
      {
        pluginId: "terminal",
        problems: ["Stage merged of process core/build has no forward transition to split"],
      },
    ]);
    expect(process).toEqual({ ...BUILD, limits: { maxFixRounds: 2, maxRedRounds: 5 } });
  });

  it("reports a patch for an unknown process", () => {
    expect(unknownProcessProblem(patch({ process: "core/nope" }), ["core/build"])).toBe(
      "Unknown process core/nope",
    );
    expect(unknownProcessProblem(patch({}), ["core/build"])).toBeNull();
  });
});
